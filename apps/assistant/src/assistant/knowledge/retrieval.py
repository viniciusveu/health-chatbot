"""How the agent finds the sections it answers from, chosen by RETRIEVAL_MODE.

- `vector`: the question is embedded and pgvector returns the closest
  sections. Answers need a similarity above the calibrated threshold, so the
  knowledge base can grow without growing the prompt.
- `full_context`: every section goes to the model, read from the Markdown
  files at startup. No embeddings, no index and no ingestion step, so a setup
  with Claude needs one key only. The prompt is the same for every question,
  which makes it a stable prefix for the provider's prompt cache. It fits a
  small knowledge base, such as a clinic's FAQ: this one is about 2,000 tokens.

Both modes keep the grounding gate: an answer goes out only when it cites
sections the model was given.
"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from psycopg_pool import ConnectionPool

from assistant.config import Settings
from assistant.knowledge.chunking import KnowledgeBaseError, load_knowledge_base
from assistant.knowledge.embeddings import make_embedder
from assistant.knowledge.ingest import warn_if_index_stale
from assistant.knowledge.store import KnowledgeStore, SearchResult

Retriever = Callable[[str], list[SearchResult]]

FULL_CONTEXT_MAX_CHARS = 200_000
"""About 50,000 tokens. Above that, each answer pays for a long prompt and the
model has to find the right section in it: use `vector` instead."""

FULL_CONTEXT_SCORE = 1.0
"""Nothing is ranked in full_context mode, so every section has the same score."""


@dataclass(frozen=True)
class Retrieval:
    retrieve: Retriever
    score_threshold: float | None
    """Similarity below which the agent hands off. None in full_context mode,
    where there is no similarity: the grounding gate decides alone."""
    summary: str
    """How sections are found, for the startup log."""


def full_context_sections(directory: Path) -> list[SearchResult]:
    """Every section of the knowledge base, in a stable order (files by name,
    sections as written), so the prompt is byte-identical between questions."""
    chunks = load_knowledge_base(directory)
    size = sum(len(chunk.text) for chunk in chunks)
    if size > FULL_CONTEXT_MAX_CHARS:
        raise KnowledgeBaseError(
            f"The knowledge base has {size:,} characters, more than the "
            f"{FULL_CONTEXT_MAX_CHARS:,} that RETRIEVAL_MODE=full_context allows. "
            "Use RETRIEVAL_MODE=vector and run assistant-ingest."
        )
    return [
        SearchResult(c.id, c.source, c.document, c.section, c.content, FULL_CONTEXT_SCORE)
        for c in chunks
    ]


def full_context_retrieval(directory: Path) -> Retrieval:
    sections = full_context_sections(directory)
    size = sum(len(s.content) for s in sections)
    return Retrieval(
        retrieve=lambda _question: sections,
        score_threshold=None,
        summary=f"full context: {len(sections)} sections, {size:,} characters",
    )


@contextmanager
def open_retrieval(settings: Settings, pool: ConnectionPool | None = None) -> Iterator[Retrieval]:
    """The retrieval for RETRIEVAL_MODE. In vector mode it searches pgvector,
    through `pool` when the caller shares one, or a connection of its own that
    is closed on exit. Full context mode needs no database or embeddings key."""
    if settings.retrieval_mode == "full_context":
        yield full_context_retrieval(settings.knowledge_base_dir)
        return

    embedder = make_embedder(settings)
    if pool is not None:
        store = KnowledgeStore(pool, settings.embedding_dimensions)
    else:
        store = KnowledgeStore.connect(settings.database_url, settings.embedding_dimensions)
    try:
        warn_if_index_stale(settings.knowledge_base_dir, store, embedder)
        yield Retrieval(
            retrieve=lambda q: store.search(embedder.embed_query(q), settings.retrieval_top_k),
            score_threshold=settings.handoff_score_threshold,
            summary=(
                f"vector: {settings.embedding_provider} {embedder.model_name} "
                f"({embedder.dimensions} dims), top {settings.retrieval_top_k}, "
                f"handoff below {settings.handoff_score_threshold:.2f} similarity"
            ),
        )
    finally:
        if pool is None:
            store.close()
