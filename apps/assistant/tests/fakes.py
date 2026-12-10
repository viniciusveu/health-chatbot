import hashlib
import re

from assistant.knowledge.embeddings import l2_normalize


class FakeEmbedder:
    """Deterministic bag-of-words embedder: texts that share words are close.

    Good enough to test ranking and ingestion without calling an API.
    """

    def __init__(self, dimensions: int = 64, model_name: str = "fake-embedding"):
        self.dimensions = dimensions
        self.model_name = model_name
        self.calls: list[list[str]] = []

    def _vector(self, text: str) -> list[float]:
        vector = [0.0] * self.dimensions
        for word in re.findall(r"\w+", text.lower()):
            digest = hashlib.md5(word.encode()).digest()
            vector[int.from_bytes(digest[:4], "big") % self.dimensions] += 1.0
        return l2_normalize(vector)

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(list(texts))
        return [self._vector(text) for text in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._vector(text)


class InMemoryStore:
    """Implements the subset of KnowledgeStore used by the ingestion."""

    def __init__(self):
        self.rows: dict[str, tuple[str, list[float]]] = {}

    def stored_dimensions(self) -> int | None:
        return len(next(iter(self.rows.values()))[1]) if self.rows else None

    def fingerprints(self) -> dict[str, str]:
        return {chunk_id: fingerprint for chunk_id, (fingerprint, _) in self.rows.items()}

    def sync(self, upserts, deletions) -> None:
        for chunk, fingerprint, vector in upserts:
            self.rows[chunk.id] = (fingerprint, vector)
        for chunk_id in deletions:
            self.rows.pop(chunk_id, None)


class InMemoryInteractions:
    """Implements InteractionRepository, with switches to simulate a database outage."""

    def __init__(self):
        self.rows: dict[int, object] = {}
        self.fail_exists = False
        self.fail_record = False

    def exists(self, event_id: int) -> bool:
        if self.fail_exists:
            raise RuntimeError("database unavailable")
        return event_id in self.rows

    def record(self, interaction) -> None:
        if self.fail_record:
            raise RuntimeError("database unavailable")
        self.rows.setdefault(interaction.event_id, interaction)


class RecordingPublisher:
    def __init__(self, error: Exception | None = None):
        self.packets: list[bytes] = []
        self.error = error

    async def __call__(self, body: bytes) -> None:
        if self.error:
            raise self.error
        self.packets.append(body)
