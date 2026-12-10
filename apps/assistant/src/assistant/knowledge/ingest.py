"""Incremental ingestion of the knowledge base into pgvector.

Only new or changed chunks are sent to the embedding API: each chunk keeps
a fingerprint of its text and of the embedding model, so running the
ingestion twice costs nothing and changing the model re-embeds everything.
Chunks removed from the Markdown files are deleted from the store.
"""

import argparse
import logging
from dataclasses import dataclass, field

from assistant.config import Settings
from assistant.knowledge.chunking import Chunk, load_knowledge_base
from assistant.knowledge.embeddings import Embedder, GeminiEmbedder
from assistant.knowledge.store import KnowledgeStore

logger = logging.getLogger(__name__)


@dataclass
class IngestionPlan:
    to_embed: list[tuple[Chunk, str]] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    to_delete: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class IngestionReport:
    embedded: int
    unchanged: int
    deleted: int


def plan_ingestion(
    chunks: list[Chunk], stored: dict[str, str], embedding_model: str, dimensions: int
) -> IngestionPlan:
    plan = IngestionPlan()
    for chunk in chunks:
        fingerprint = chunk.fingerprint(embedding_model, dimensions)
        if stored.get(chunk.id) == fingerprint:
            plan.unchanged.append(chunk.id)
        else:
            plan.to_embed.append((chunk, fingerprint))

    current_ids = {chunk.id for chunk in chunks}
    plan.to_delete = sorted(set(stored) - current_ids)
    return plan


def ingest(chunks: list[Chunk], store: KnowledgeStore, embedder: Embedder) -> IngestionReport:
    plan = plan_ingestion(chunks, store.fingerprints(), embedder.model_name, embedder.dimensions)

    vectors = (
        embedder.embed_documents([chunk.text for chunk, _ in plan.to_embed])
        if plan.to_embed
        else []
    )
    store.sync(
        upserts=[
            (chunk, fingerprint, vector)
            for (chunk, fingerprint), vector in zip(plan.to_embed, vectors, strict=True)
        ],
        deletions=plan.to_delete,
    )

    return IngestionReport(
        embedded=len(plan.to_embed), unchanged=len(plan.unchanged), deleted=len(plan.to_delete)
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Embed the knowledge base into pgvector.")
    parser.add_argument(
        "--rebuild",
        action="store_true",
        help="drop and recreate the table (needed after changing EMBEDDING_DIMENSIONS)",
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

    settings = Settings()
    chunks = load_knowledge_base(settings.knowledge_base_dir)
    embedder = GeminiEmbedder(
        settings.embedding_model, settings.embedding_dimensions, settings.google_api_key
    )
    store = KnowledgeStore.connect(settings.database_url, settings.embedding_dimensions)
    try:
        store.ensure_schema(rebuild=args.rebuild)
        report = ingest(chunks, store, embedder)
    finally:
        store.close()

    logger.info(
        "Knowledge base synced: %d embedded, %d unchanged, %d deleted",
        report.embedded,
        report.unchanged,
        report.deleted,
    )


if __name__ == "__main__":
    main()
