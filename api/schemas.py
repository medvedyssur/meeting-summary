from __future__ import annotations

from datetime import date

from pydantic import BaseModel, Field, field_validator

MAX_TRANSCRIPT_CHARS = 25000

_EMPTY_MARKERS = {
    "",
    "-",
    "—",
    "–",
    "нет",
    "не указан",
    "не указана",
    "не указано",
    "не указаны",
    "неизвестно",
    "не уточнён",
    "не уточнен",
    "не уточнена",
    "не уточнено",
    "отсутствует",
    "null",
    "none",
    "n/a",
}


class SummarizeRequest(BaseModel):
    transcript: str = Field(..., description="Текст расшифровки встречи")
    meeting_date: str | None = Field(
        default=None,
        description="Локальная дата встречи в формате YYYY-MM-DD",
    )

    @field_validator("transcript")
    @classmethod
    def validate_transcript(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Введите текст расшифровки встречи.")
        if len(cleaned) > MAX_TRANSCRIPT_CHARS:
            raise ValueError(
                f"Текст слишком длинный ({len(cleaned)} символов). "
                f"Максимум — {MAX_TRANSCRIPT_CHARS} символов."
            )
        return cleaned

    @field_validator("meeting_date", mode="before")
    @classmethod
    def normalize_meeting_date(cls, value: object) -> str | None:
        if value is None:
            return None
        cleaned = str(value).strip()
        if not cleaned:
            return None
        try:
            return date.fromisoformat(cleaned).isoformat()
        except ValueError:
            return None


class TaskItem(BaseModel):
    description: str = Field(..., min_length=1)
    assignee: str | None = None
    deadline: str | None = None

    @field_validator("description")
    @classmethod
    def clean_description(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Описание задачи не может быть пустым.")
        return cleaned

    @field_validator("assignee", "deadline", mode="before")
    @classmethod
    def normalize_optional(cls, value: object) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            value = str(value)
        cleaned = value.strip()
        if cleaned.lower() in _EMPTY_MARKERS:
            return None
        return cleaned


class SummarizeResponse(BaseModel):
    summary: str = Field(..., min_length=1)
    tasks: list[TaskItem] = Field(default_factory=list)
    model: str = ""

    @field_validator("summary")
    @classmethod
    def clean_summary(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Резюме встречи не может быть пустым.")
        return cleaned


class TranscribeResponse(BaseModel):
    text: str = Field(..., min_length=1)
    model: str = ""

    @field_validator("text")
    @classmethod
    def clean_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Не удалось распознать речь в файле.")
        return cleaned
