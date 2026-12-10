from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[4]


class Settings(BaseSettings):
    """Configuration read from environment variables (and .env at the repo root)."""

    model_config = SettingsConfigDict(env_file=REPO_ROOT / ".env", extra="ignore")

    database_url: str = Field(alias="ASSISTANT_DATABASE_URL")
    google_api_key: str | None = Field(default=None, alias="GOOGLE_API_KEY")
    embedding_model: str = Field(default="gemini-embedding-001", alias="EMBEDDING_MODEL")
    embedding_dimensions: int = Field(default=768, alias="EMBEDDING_DIMENSIONS")
    knowledge_base_dir: Path = Field(
        default=REPO_ROOT / "knowledge-base", alias="KNOWLEDGE_BASE_DIR"
    )
    rabbitmq_url: str = Field(default="amqp://guest:guest@localhost:5672", alias="RABBITMQ_URL")
    chat_model: str = Field(default="gemini-3.5-flash-lite", alias="CHAT_MODEL")
    retrieval_top_k: int = Field(default=4, alias="RETRIEVAL_TOP_K")
    handoff_score_threshold: float = Field(
        default=0.6,
        alias="HANDOFF_SCORE_THRESHOLD",
        description="Below this similarity the assistant hands off. Calibrate with assistant-eval.",
    )
