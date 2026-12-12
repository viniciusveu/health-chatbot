import re
from pathlib import Path
from typing import Literal

from pydantic import Field, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[4]

ChatProvider = Literal["gemini", "anthropic", "openai"]
EmbeddingProvider = Literal["gemini", "openai"]
"""Anthropic has no embeddings API."""

DEFAULT_CHAT_MODELS: dict[str, str] = {
    "gemini": "gemini-3.5-flash-lite",
    "anthropic": "claude-opus-5-5",
    "openai": "gpt-6-luna",
}
DEFAULT_EMBEDDING_MODELS: dict[str, str] = {
    "gemini": "gemini-embedding-001",
    "openai": "text-embedding-3-small",
}
# Model names that clearly belong to one provider, to catch a model left over
# in .env after switching providers.
_MODEL_PATTERNS = {
    "gemini": re.compile(r"(models/)?gemini-", re.IGNORECASE),
    "anthropic": re.compile(r"claude-", re.IGNORECASE),
    "openai": re.compile(r"(gpt-|chatgpt-|o\d|text-embedding-(3|ada))", re.IGNORECASE),
}
# Largest EMBEDDING_DIMENSIONS each known embedding model accepts.
_MAX_EMBEDDING_DIMENSIONS = {
    "gemini-embedding-001": 3072,
    "text-embedding-3-small": 1536,
    "text-embedding-3-large": 3072,
}


class Settings(BaseSettings):
    """Configuration read from environment variables (and .env at the repo root)."""

    model_config = SettingsConfigDict(env_file=REPO_ROOT / ".env", extra="ignore")

    database_url: str = Field(alias="ASSISTANT_DATABASE_URL")
    google_api_key: str | None = Field(default=None, alias="GOOGLE_API_KEY")
    anthropic_api_key: str | None = Field(default=None, alias="ANTHROPIC_API_KEY")
    openai_api_key: str | None = Field(default=None, alias="OPENAI_API_KEY")
    embedding_provider: EmbeddingProvider = Field(default="gemini", alias="EMBEDDING_PROVIDER")
    embedding_model: str | None = Field(
        default=None, alias="EMBEDDING_MODEL", description="Unset: the provider's default."
    )
    embedding_dimensions: int = Field(default=768, alias="EMBEDDING_DIMENSIONS")
    knowledge_base_dir: Path = Field(
        default=REPO_ROOT / "knowledge-base", alias="KNOWLEDGE_BASE_DIR"
    )
    rabbitmq_url: str = Field(default="amqp://guest:guest@localhost:5672", alias="RABBITMQ_URL")
    chat_provider: ChatProvider = Field(default="gemini", alias="CHAT_PROVIDER")
    chat_model: str | None = Field(
        default=None, alias="CHAT_MODEL", description="Unset: the provider's default."
    )
    retrieval_top_k: int = Field(default=4, alias="RETRIEVAL_TOP_K")
    handoff_score_threshold: float = Field(
        default=0.6,
        alias="HANDOFF_SCORE_THRESHOLD",
        description="Below this similarity the assistant hands off. Calibrate with assistant-eval.",
    )
    history_turns: int = Field(
        default=3,
        ge=0,
        alias="HISTORY_TURNS",
        description="Earlier turns used to understand a follow-up. 0 turns it off.",
    )
    history_window_minutes: int = Field(
        default=30,
        gt=0,
        alias="HISTORY_WINDOW_MINUTES",
        description="Only turns this recent count as the same conversation.",
    )

    @field_validator(
        "chat_model",
        "embedding_model",
        "google_api_key",
        "anthropic_api_key",
        "openai_api_key",
        mode="before",
    )
    @classmethod
    def _empty_is_unset(cls, value: object) -> object:
        # `KEY=` in .env (or `${KEY:-}` in compose) means "not set".
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("chat_provider", "embedding_provider", mode="before")
    @classmethod
    def _normalize_provider(cls, value: object, info: ValidationInfo) -> object:
        # Same leniency as LLM_PROVIDER in chatbot-core, which reads this .env too.
        if isinstance(value, str):
            value = value.strip().lower()
            if not value:
                return cls.model_fields[info.field_name].default
        return value

    @model_validator(mode="after")
    def _models_match_providers(self) -> Settings:
        _check_model("CHAT_MODEL", self.chat_model, "CHAT_PROVIDER", self.chat_provider)
        _check_model(
            "EMBEDDING_MODEL", self.embedding_model, "EMBEDDING_PROVIDER", self.embedding_provider
        )
        _check_dimensions(self.resolved_embedding_model, self.embedding_dimensions)
        return self

    @property
    def resolved_chat_model(self) -> str:
        return self.chat_model or DEFAULT_CHAT_MODELS[self.chat_provider]

    @property
    def resolved_embedding_model(self) -> str:
        return self.embedding_model or DEFAULT_EMBEDDING_MODELS[self.embedding_provider]


def _check_model(model_key: str, model: str | None, provider_key: str, provider: str) -> None:
    if not model:
        return
    for other, pattern in _MODEL_PATTERNS.items():
        if other != provider and pattern.match(model):
            raise ValueError(
                f"{model_key}={model} belongs to {other}, but {provider_key}={provider}. "
                f"Change {model_key} or leave it unset for the {provider} default."
            )


def _check_dimensions(model: str, dimensions: int) -> None:
    if model.lower().startswith("text-embedding-ada"):
        # The OpenAI API rejects `dimensions` for this model.
        raise ValueError(
            f"EMBEDDING_MODEL={model} has a fixed size. Use text-embedding-3-small or "
            "text-embedding-3-large, which accept EMBEDDING_DIMENSIONS."
        )
    maximum = _MAX_EMBEDDING_DIMENSIONS.get(model)
    if maximum and not 1 <= dimensions <= maximum:
        raise ValueError(
            f"EMBEDDING_DIMENSIONS={dimensions} is out of range for {model} (1 to {maximum})"
        )


def require_key(value: str | None, key: str, provider_key: str, provider: str) -> str:
    """API keys are optional in Settings (each provider needs only its own)."""
    if not value:
        raise ValueError(f"{key} is required for {provider_key}={provider}")
    return value
