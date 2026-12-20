from __future__ import annotations

import hmac
import os
import sys
import time
from collections import defaultdict, deque
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi import FastAPI, File, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from api.llm import (
    ALLOWED_MEDIA_EXTENSIONS,
    MAX_MEDIA_UPLOAD_BYTES,
    LLMError,
    is_valid_media_magic,
    load_config,
    summarize_transcript,
    transcribe_audio,
)
from api.schemas import SummarizeRequest, SummarizeResponse, TranscribeResponse

STATIC_DIR = ROOT / "static"

_RATE_LOCK = Lock()
_RATE_BUCKETS: dict[tuple[str, str], deque[float]] = defaultdict(deque)

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data: blob:; "
        "media-src 'self' blob:; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self'; "
        "form-action 'self'"
    ),
}

app = FastAPI(
    title="Конспект — Резюме встреч",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def _get_rate_limit(env_name: str, default: int) -> int:
    raw = os.getenv(env_name, str(default)).strip()
    try:
        return max(0, int(raw))
    except ValueError:
        return default


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip() or "unknown"
    return request.client.host if request.client else "unknown"


def _check_access_token(request: Request) -> JSONResponse | None:
    expected = os.getenv("APP_ACCESS_TOKEN", "").strip()
    if not expected:
        return None
    provided = request.headers.get("x-access-token", "").strip()
    if not provided or not hmac.compare_digest(provided, expected):
        return JSONResponse(
            status_code=401,
            content={"detail": "Требуется корректный токен доступа."},
        )
    return None


def _rate_limit(
    request: Request,
    bucket: str,
    limit: int,
    window_seconds: int = 60,
) -> JSONResponse | None:
    if limit <= 0:
        return None
    now = time.monotonic()
    key = (bucket, _client_ip(request))
    with _RATE_LOCK:
        dq = _RATE_BUCKETS[key]
        while dq and now - dq[0] >= window_seconds:
            dq.popleft()
        if len(dq) >= limit:
            retry_after = max(1, int(window_seconds - (now - dq[0])))
            return JSONResponse(
                status_code=429,
                headers={"Retry-After": str(retry_after)},
                content={
                    "detail": f"Слишком много запросов. Повторите попытку через {retry_after} сек."
                },
            )
        dq.append(now)
    return None


@app.middleware("http")
async def security_middleware(request: Request, call_next):
    if request.url.path.startswith("/api/") and request.method not in ("GET", "HEAD", "OPTIONS"):
        if request.headers.get("sec-fetch-site") == "cross-site":
            return JSONResponse(
                status_code=403,
                content={"detail": "Межсайтовые запросы запрещены."},
                headers=_SECURITY_HEADERS,
            )
        origin = request.headers.get("origin")
        host = request.headers.get("host", "")
        if origin and host:
            origin_host = urlsplit(origin).netloc.lower()
            if origin_host and origin_host != host.lower():
                return JSONResponse(
                    status_code=403,
                    content={"detail": "Запрос с другого домена запрещён."},
                    headers=_SECURITY_HEADERS,
                )

    response = await call_next(request)
    for header_name, header_value in _SECURITY_HEADERS.items():
        response.headers.setdefault(header_name, header_value)
    return response


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    request: Request,
    exc: RequestValidationError,
) -> JSONResponse:
    errors = exc.errors()
    message = "Проверьте корректность введённого текста."
    if errors:
        raw_msg = str(errors[0].get("msg", "")).strip()
        if raw_msg.startswith("Value error, "):
            raw_msg = raw_msg.removeprefix("Value error, ").strip()
        if raw_msg and "Field required" not in raw_msg and "string_type" not in raw_msg:
            message = raw_msg
        elif "Field required" in raw_msg:
            message = "Введите текст расшифровки встречи."
    return JSONResponse(status_code=422, content={"detail": message})


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
async def health() -> dict[str, object]:
    cfg = load_config()
    return {
        "status": "ok",
        "configured": bool(cfg.api_key),
        "model": cfg.model,
        "transcribe_model": cfg.transcribe_model,
    }


@app.post("/api/summarize", response_model=SummarizeResponse)
async def summarize(
    request: Request,
    payload: SummarizeRequest,
) -> SummarizeResponse | JSONResponse:
    auth_error = _check_access_token(request)
    if auth_error is not None:
        return auth_error
    limit_error = _rate_limit(
        request,
        "summarize",
        _get_rate_limit("RATE_LIMIT_SUMMARIZE_RPM", 12),
    )
    if limit_error is not None:
        return limit_error
    try:
        return await summarize_transcript(
            payload.transcript,
            meeting_date=payload.meeting_date,
        )
    except LLMError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.message},
        )


@app.post("/api/transcribe", response_model=TranscribeResponse)
async def transcribe(
    request: Request,
    file: UploadFile = File(...),
) -> TranscribeResponse | JSONResponse:
    auth_error = _check_access_token(request)
    if auth_error is not None:
        return auth_error
    limit_error = _rate_limit(
        request,
        "transcribe",
        _get_rate_limit("RATE_LIMIT_TRANSCRIBE_RPM", 20),
    )
    if limit_error is not None:
        return limit_error

    filename = file.filename or "audio.wav"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_MEDIA_EXTENSIONS:
        supported = ", ".join(sorted(ALLOWED_MEDIA_EXTENSIONS))
        return JSONResponse(
            status_code=400,
            content={
                "detail": f"Формат «{ext or 'без расширения'}» не поддерживается. Поддерживаются: {supported}."
            },
        )

    file_bytes = await file.read(MAX_MEDIA_UPLOAD_BYTES + 1)
    if not file_bytes:
        return JSONResponse(
            status_code=400,
            content={"detail": "Загруженный файл пуст."},
        )
    if len(file_bytes) > MAX_MEDIA_UPLOAD_BYTES:
        return JSONResponse(
            status_code=413,
            content={
                "detail": "Файл превышает ограничение 4 МБ на один запрос. Используйте браузерную нарезку или файл поменьше."
            },
        )
    if not is_valid_media_magic(ext, file_bytes):
        return JSONResponse(
            status_code=400,
            content={
                "detail": f"Содержимое файла не похоже на корректный медиафайл формата «{ext}»."
            },
        )

    try:
        return await transcribe_audio(
            file_bytes=file_bytes,
            filename=filename,
            content_type=None,
        )
    except LLMError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.message},
        )
