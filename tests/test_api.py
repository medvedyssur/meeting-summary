from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from api.index import app
from api.llm import MAX_MEDIA_UPLOAD_BYTES, LLMError
from api.schemas import SummarizeResponse, TaskItem, TranscribeResponse

client = TestClient(app)


def test_index_returns_html():
    response = client.get("/")
    assert response.status_code == 200
    assert "Конспект" in response.text
    assert "Разобрать встречу" in response.text


def test_health_endpoint():
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "configured" in data
    assert "model" in data
    assert "transcribe_model" in data


def test_summarize_rejects_empty_and_whitespace():
    with patch("api.index.summarize_transcript", new_callable=AsyncMock) as mock_llm:
        for bad in ("", "   \n\t  "):
            response = client.post("/api/summarize", json={"transcript": bad})
            assert response.status_code == 422
            assert "Введите текст" in response.json()["detail"]
        mock_llm.assert_not_called()


def test_summarize_success_mocked():
    fake_result = SummarizeResponse(
        summary="Команда договорилась выпустить первую версию в пятницу.",
        tasks=[
            TaskItem(description="Подготовить макет", assignee="Аня", deadline=None),
            TaskItem(description="Проверить форму", assignee="Борис", deadline=None),
        ],
        model="openai/gpt-oss-120b",
    )
    with patch(
        "api.index.summarize_transcript",
        new_callable=AsyncMock,
        return_value=fake_result,
    ):
        response = client.post(
            "/api/summarize",
            json={
                "transcript": "Договорились выпустить первую версию в пятницу. Аня подготовит макет, Борис проверит форму."
            },
        )
    assert response.status_code == 200
    body = response.json()
    assert body["summary"] == fake_result.summary
    assert len(body["tasks"]) == 2
    assert body["tasks"][0]["deadline"] is None


def test_summarize_llm_timeout_returns_504():
    with patch(
        "api.index.summarize_transcript",
        new_callable=AsyncMock,
        side_effect=LLMError("Модель не успела ответить. Попробуйте повторить запрос.", 504),
    ):
        response = client.post("/api/summarize", json={"transcript": "Обсудили задачу."})
    assert response.status_code == 504
    assert "не успела ответить" in response.json()["detail"]


def test_transcribe_endpoint_mocked():
    fake = TranscribeResponse(text="Команда обсудила запуск.", model="whisper-large-v3-turbo")
    with patch("api.index.transcribe_audio", new_callable=AsyncMock, return_value=fake):
        response = client.post(
            "/api/transcribe",
            files={"file": ("meeting.wav", b"RIFF\x24\x00\x00\x00WAVEfmt ", "audio/wav")},
        )
    assert response.status_code == 200
    assert response.json()["text"] == "Команда обсудила запуск."
    assert response.json()["model"] == "whisper-large-v3-turbo"


def test_transcribe_rejects_unsupported_extension():
    response = client.post(
        "/api/transcribe",
        files={"file": ("report.pdf", b"%PDF-1.4", "application/pdf")},
    )
    assert response.status_code == 400
    assert "не поддерживается" in response.json()["detail"]


def test_transcribe_rejects_oversized_file():
    response = client.post(
        "/api/transcribe",
        files={"file": ("huge.wav", b"0" * (MAX_MEDIA_UPLOAD_BYTES + 1), "audio/wav")},
    )
    assert response.status_code == 413
    assert "4 МБ" in response.json()["detail"]


def test_summarize_forwards_meeting_date():
    fake_result = SummarizeResponse(
        summary="Обсудили запуск.",
        tasks=[TaskItem(description="Обновить тексты", assignee="Ольга", deadline="до среды (23 декабря)")],
        model="openai/gpt-oss-120b",
    )
    with patch(
        "api.index.summarize_transcript",
        new_callable=AsyncMock,
        return_value=fake_result,
    ) as mock_llm:
        response = client.post(
            "/api/summarize",
            json={"transcript": "Ольга до среды обновит тексты.", "meeting_date": "2026-12-20"},
        )
    assert response.status_code == 200
    mock_llm.assert_awaited_once_with("Ольга до среды обновит тексты.", meeting_date="2026-12-20")


def test_security_headers_and_docs_disabled():
    res_index = client.get("/")
    assert res_index.headers.get("x-content-type-options") == "nosniff"
    assert res_index.headers.get("x-frame-options") == "DENY"
    assert "default-src 'self'" in res_index.headers.get("content-security-policy", "")

    res_health = client.get("/api/health")
    assert res_health.headers.get("x-content-type-options") == "nosniff"

    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_cross_site_post_blocked():
    res = client.post(
        "/api/summarize",
        json={"transcript": "Тестовая встреча."},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert res.status_code == 403


def test_transcribe_rejects_invalid_magic_bytes():
    res = client.post(
        "/api/transcribe",
        files={"file": ("fake.wav", b"%PDF-1.4notactuallywav", "audio/wav")},
    )
    assert res.status_code == 400
    assert "медиафайл" in res.json()["detail"]


def test_summarize_rate_limit(monkeypatch):
    from api import index as api_index

    api_index._RATE_BUCKETS.clear()
    monkeypatch.setenv("RATE_LIMIT_SUMMARIZE_RPM", "2")
    fake_result = SummarizeResponse(summary="Итог.", tasks=[], model="m")
    with patch("api.index.summarize_transcript", new_callable=AsyncMock, return_value=fake_result):
        assert client.post("/api/summarize", json={"transcript": "Один."}).status_code == 200
        assert client.post("/api/summarize", json={"transcript": "Два."}).status_code == 200
        third = client.post("/api/summarize", json={"transcript": "Три."})
    assert third.status_code == 429
    assert "Retry-After" in third.headers
    api_index._RATE_BUCKETS.clear()


def test_access_token_gate(monkeypatch):
    monkeypatch.setenv("APP_ACCESS_TOKEN", "secret-token-123")
    fake_result = SummarizeResponse(summary="Итог.", tasks=[], model="m")
    with patch("api.index.summarize_transcript", new_callable=AsyncMock, return_value=fake_result):
        assert client.post("/api/summarize", json={"transcript": "Тест."}).status_code == 401
        assert (
            client.post(
                "/api/summarize",
                json={"transcript": "Тест."},
                headers={"X-Access-Token": "wrong"},
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/api/summarize",
                json={"transcript": "Тест."},
                headers={"X-Access-Token": "secret-token-123"},
            ).status_code
            == 200
        )
