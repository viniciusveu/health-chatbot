"""Knowledge chunks stored in PostgreSQL with pgvector.

The project already runs PostgreSQL, so pgvector adds semantic search
without another piece of infrastructure. An HNSW index on cosine distance
keeps queries fast as the knowledge base grows.
"""

from collections.abc import Iterable
from dataclasses import dataclass

import numpy as np
import psycopg
from pgvector.psycopg import register_vector
from psycopg import sql

from assistant.knowledge.chunking import Chunk

TABLE = "knowledge_chunks"


@dataclass(frozen=True)
class SearchResult:
    id: str
    source: str
    document: str
    section: str
    content: str
    score: float
    """Cosine similarity between the question and the chunk, from -1 to 1."""


class KnowledgeStore:
    def __init__(self, connection: psycopg.Connection, dimensions: int):
        self._conn = connection
        self._dimensions = dimensions

    @classmethod
    def connect(cls, database_url: str, dimensions: int) -> "KnowledgeStore":
        # Autocommit, so reads do not leave a transaction open and every
        # `transaction()` block below is a real transaction (not a savepoint
        # of an implicit one that would be rolled back on close).
        connection = psycopg.connect(database_url, autocommit=True)
        connection.execute("CREATE EXTENSION IF NOT EXISTS vector")
        register_vector(connection)
        return cls(connection, dimensions)

    def close(self) -> None:
        self._conn.close()

    def ensure_schema(self, rebuild: bool = False) -> None:
        """Creates the table and index. `rebuild` drops it first, which is
        required after changing the embedding size."""
        with self._conn.transaction():
            if rebuild:
                self._conn.execute(sql.SQL("DROP TABLE IF EXISTS {}").format(sql.Identifier(TABLE)))
            self._conn.execute(
                sql.SQL(
                    """
                    CREATE TABLE IF NOT EXISTS {table} (
                        id text PRIMARY KEY,
                        source text NOT NULL,
                        document text NOT NULL,
                        section text NOT NULL,
                        content text NOT NULL,
                        fingerprint text NOT NULL,
                        embedding vector({dims}) NOT NULL,
                        updated_at timestamptz NOT NULL DEFAULT now()
                    )
                    """
                ).format(table=sql.Identifier(TABLE), dims=sql.Literal(self._dimensions))
            )
            self._conn.execute(
                sql.SQL(
                    "CREATE INDEX IF NOT EXISTS {index} ON {table} "
                    "USING hnsw (embedding vector_cosine_ops)"
                ).format(
                    index=sql.Identifier(f"{TABLE}_embedding_idx"), table=sql.Identifier(TABLE)
                )
            )

    def fingerprints(self) -> dict[str, str]:
        rows = self._conn.execute(
            sql.SQL("SELECT id, fingerprint FROM {}").format(sql.Identifier(TABLE))
        ).fetchall()
        return dict(rows)

    def sync(
        self,
        upserts: Iterable[tuple[Chunk, str, list[float]]],
        deletions: Iterable[str],
    ) -> None:
        """Applies an ingestion plan atomically: readers never see a
        half-updated knowledge base."""
        upsert_query = sql.SQL(
            """
            INSERT INTO {table} (id, source, document, section, content, fingerprint, embedding)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                source = EXCLUDED.source,
                document = EXCLUDED.document,
                section = EXCLUDED.section,
                content = EXCLUDED.content,
                fingerprint = EXCLUDED.fingerprint,
                embedding = EXCLUDED.embedding,
                updated_at = now()
            """
        ).format(table=sql.Identifier(TABLE))

        with self._conn.transaction(), self._conn.cursor() as cursor:
            cursor.executemany(
                upsert_query,
                [
                    (
                        chunk.id,
                        chunk.source,
                        chunk.document,
                        chunk.section,
                        chunk.content,
                        fingerprint,
                        np.asarray(vector, dtype=np.float32),
                    )
                    for chunk, fingerprint, vector in upserts
                ],
            )
            ids = list(deletions)
            if ids:
                cursor.execute(
                    sql.SQL("DELETE FROM {} WHERE id = ANY(%s)").format(sql.Identifier(TABLE)),
                    (ids,),
                )

    def search(self, query_vector: list[float], limit: int = 4) -> list[SearchResult]:
        """Returns the chunks closest to the question, best first."""
        vector = np.asarray(query_vector, dtype=np.float32)
        rows = self._conn.execute(
            sql.SQL(
                """
                SELECT id, source, document, section, content,
                       1 - (embedding <=> %s) AS score
                FROM {table}
                ORDER BY embedding <=> %s
                LIMIT %s
                """
            ).format(table=sql.Identifier(TABLE)),
            (vector, vector, limit),
        ).fetchall()
        return [SearchResult(*row[:5], score=float(row[5])) for row in rows]
