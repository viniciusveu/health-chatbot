"""What the assistant answered, one row per inbound WhatsApp message.

The table does two jobs:

- idempotency: RabbitMQ delivers at least once, and `event_id` (the id of the
  inbound message in `message_log`) tells a redelivery from a new question;
- handoff queue and analytics: rows with route `handoff` are the questions the
  team must answer, and their reasons show where the knowledge base has gaps.

The patient's number is not copied here. The team finds it through
`message_log.id = event_id`, so personal data stays in one place.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

import psycopg

TABLE = "assistant_interactions"


@dataclass(frozen=True)
class Interaction:
    event_id: int
    question: str
    route: str
    handoff_reason: str | None
    sources: Sequence[str]
    top_score: float | None
    reply: str


class InteractionRepository(Protocol):
    def exists(self, event_id: int) -> bool: ...

    def record(self, interaction: Interaction) -> None: ...


class InteractionStore:
    def __init__(self, connection: psycopg.Connection):
        self._conn = connection

    def ensure_schema(self) -> None:
        with self._conn.transaction():
            self._conn.execute(
                f"""
                CREATE TABLE IF NOT EXISTS {TABLE} (
                    event_id integer PRIMARY KEY,
                    question text NOT NULL,
                    route text NOT NULL,
                    handoff_reason text,
                    sources text[] NOT NULL DEFAULT '{{}}',
                    top_score real,
                    reply text NOT NULL,
                    created_at timestamptz NOT NULL DEFAULT now()
                )
                """
            )
            self._conn.execute(
                f"CREATE INDEX IF NOT EXISTS {TABLE}_handoffs_idx "
                f"ON {TABLE} (created_at) WHERE route = 'handoff'"
            )

    def exists(self, event_id: int) -> bool:
        row = self._conn.execute(
            f"SELECT 1 FROM {TABLE} WHERE event_id = %s", (event_id,)
        ).fetchone()
        return row is not None

    def record(self, interaction: Interaction) -> None:
        self._conn.execute(
            f"""
            INSERT INTO {TABLE}
                (event_id, question, route, handoff_reason, sources, top_score, reply)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (event_id) DO NOTHING
            """,
            (
                interaction.event_id,
                interaction.question,
                interaction.route,
                interaction.handoff_reason,
                list(interaction.sources),
                interaction.top_score,
                interaction.reply,
            ),
        )
