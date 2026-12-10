"""Embedding models behind a small protocol, so tests can use a fake."""

from typing import Protocol

import numpy as np
from langchain_google_genai import GoogleGenerativeAIEmbeddings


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
