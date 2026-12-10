"""Embedding models behind a small protocol, so tests can use a fake."""

from typing import Protocol

import numpy as np

from assistant.config import Settings, require_key

EMBEDDING_TIMEOUT_SECONDS = 15


class Embedder(Protocol):
    model_name: str
    dimensions: int

    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


def l2_normalize(vector: list[float]) -> list[float]:
    array = np.asarray(vector, dtype=np.float32)
    norm = float(np.linalg.norm(array))
    return (array / norm).tolist() if norm else array.tolist()


class GeminiEmbedder:
    """Gemini embeddings with asymmetric task types.

    Documents are embedded as RETRIEVAL_DOCUMENT and questions as
    RETRIEVAL_QUERY, which the model optimizes for short questions matching
    longer passages. gemini-embedding-001 only returns normalized vectors at
    its full size (3072), so reduced sizes are normalized here.
    """

    def __init__(self, model_name: str, dimensions: int, api_key: str | None = None):
        from langchain_google_genai import GoogleGenerativeAIEmbeddings

        self.model_name = model_name
        self.dimensions = dimensions
        self._client = GoogleGenerativeAIEmbeddings(
            model=model_name,
            google_api_key=api_key,
            output_dimensionality=dimensions,
        )

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        vectors = self._client.embed_documents(texts, task_type="RETRIEVAL_DOCUMENT")
        return [l2_normalize(vector) for vector in vectors]

    def embed_query(self, text: str) -> list[float]:
        return l2_normalize(self._client.embed_query(text, task_type="RETRIEVAL_QUERY"))


class OpenAIEmbedder:
    """OpenAI embeddings, shortened by the API to `dimensions` (text-embedding-3
    models support it) and normalized here for cosine search."""

    def __init__(self, model_name: str, dimensions: int, api_key: str, client=None):
        self.model_name = model_name
        self.dimensions = dimensions
        if client is None:
            from langchain_openai import OpenAIEmbeddings

            # The chunks are short. Skipping the token-length check avoids
            # downloading tiktoken encodings at runtime.
            client = OpenAIEmbeddings(
                model=model_name,
                dimensions=dimensions,
                api_key=api_key,
                check_embedding_ctx_length=False,
                # The SDK default is 10 minutes; a question embeds one short text.
                timeout=EMBEDDING_TIMEOUT_SECONDS,
                max_retries=1,
            )
        self._client = client

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [l2_normalize(vector) for vector in self._client.embed_documents(texts)]

    def embed_query(self, text: str) -> list[float]:
        return l2_normalize(self._client.embed_query(text))


def make_embedder(settings: Settings) -> Embedder:
    """Builds the embedder for EMBEDDING_PROVIDER. Changing the provider or the
    model changes the vector space: run assistant-ingest again afterwards."""
    model = settings.resolved_embedding_model
    if settings.embedding_provider == "openai":
        api_key = require_key(
            settings.openai_api_key, "OPENAI_API_KEY", "EMBEDDING_PROVIDER", "openai"
        )
        return OpenAIEmbedder(model, settings.embedding_dimensions, api_key)
    return GeminiEmbedder(model, settings.embedding_dimensions, settings.google_api_key)
