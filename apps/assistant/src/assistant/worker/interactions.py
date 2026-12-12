"""What the assistant answered, one row per inbound WhatsApp message.

The table does two jobs:

- idempotency: RabbitMQ delivers at least once, and `event_id` (the id of the
  inbound message in `message_log`) tells a redelivery from a new question;
- handoff queue and analytics: rows with route `handoff` are the questions the
  team must answer, and their reasons show where the knowledge base has gaps.

The patient's number is not copied here. The team finds it through
`message_log.id = event_id`, so personal data stays in one place. The same
join gives the assistant a patient's recent turns, so a follow-up such as
"e no sábado?" can be understood.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Protocol

from psycopg_pool import ConnectionPool

from assistant.agent.rewriter import Turn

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

    def recent_turns(self, event_id: int, limit: int, window: timedelta) -> list[Turn]: ...


class InteractionStore:
    def __init__(self, pool: ConnectionPool):
        self._pool = pool

    def ensure_schema(self) -> None:
        with self._pool.connection() as conn, conn.transaction():
            conn.execute(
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
            conn.execute(
                f"CREATE INDEX IF NOT EXISTS {TABLE}_handoffs_idx "
                f"ON {TABLE} (created_at) WHERE route = 'handoff'"
            )

    def exists(self, event_id: int) -> bool:
        with self._pool.connection() as conn:
            row = conn.execute(f"SELECT 1 FROM {TABLE} WHERE event_id = %s", (event_id,)).fetchone()
        return row is not None

    def record(self, interaction: Interaction) -> None:
        with self._pool.connection() as conn:
            conn.execute(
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

    def recent_turns(self, event_id: int, limit: int, window: timedelta) -> list[Turn]:
        """The patient's last `limit` answered messages before `event_id`, within
        `window` of now, oldest first. The patient is found through the inbound
        row in "MessageLog" (written by chatbot-core), by its E.164 number."""
        with self._pool.connection() as conn:
            rows = conn.execute(
                f"""
                SELECT earlier.question, earlier.reply
                FROM "MessageLog" latest
                JOIN "MessageLog" patient_log
                    ON patient_log.patient_phone = latest.patient_phone
                JOIN {TABLE} earlier ON earlier.event_id = patient_log.id
                WHERE latest.id = %(event_id)s
                  AND patient_log.id < %(event_id)s
                  AND earlier.created_at > now() - %(window)s
                  -- A message handed off as suspicious must not come back as context.
                  AND earlier.handoff_reason IS DISTINCT FROM 'suspicious_input'
                ORDER BY patient_log.id DESC
                LIMIT %(limit)s
                """,
                {"event_id": event_id, "window": window, "limit": limit},
            ).fetchall()
        return [Turn(question, reply) for question, reply in reversed(rows)]
