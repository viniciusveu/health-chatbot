import os
from datetime import timedelta

import psycopg
import pytest

from assistant.agent.rewriter import Turn
from assistant.db import open_pool
from assistant.worker.interactions import TABLE, Interaction, InteractionStore

pytestmark = pytest.mark.db


@pytest.fixture
def pool():
    pool = open_pool(os.environ["TEST_DATABASE_URL"], max_size=1)
    with pool.connection() as conn:
        conn.execute(f"DROP TABLE IF EXISTS {TABLE}")
        # Owned by chatbot-core (Prisma). The assistant reads only these two columns.
        conn.execute('DROP TABLE IF EXISTS "MessageLog"')
        conn.execute('CREATE TABLE "MessageLog" (id integer PRIMARY KEY, patient_phone text)')
    yield pool
    pool.close()


@pytest.fixture
def store(pool):
    interactions = InteractionStore(pool)
    interactions.ensure_schema()
    return interactions


def query(pool, statement: str):
    with pool.connection() as conn:
        return conn.execute(statement).fetchall()


def interaction(event_id: int, route: str = "answered", **overrides) -> Interaction:
    values = {
        "event_id": event_id,
        "question": "Precisa de jejum?",
        "route": route,
        "handoff_reason": None,
        "sources": ["preparo-de-exames#jejum"],
        "top_score": 0.8,
        "reply": "Sim.",
    }
    return Interaction(**{**values, **overrides})


def test_records_and_finds_an_interaction(store):
    assert not store.exists(1)

    store.record(interaction(1))

    assert store.exists(1)


def test_the_first_record_wins_on_redelivery(store, pool):
    store.record(interaction(1, reply="primeira"))
    store.record(interaction(1, reply="segunda"))

    rows = query(pool, f"SELECT reply, sources FROM {TABLE} WHERE event_id = 1")
    assert rows == [("primeira", ["preparo-de-exames#jejum"])]


def test_handoffs_can_be_listed_for_the_team(store, pool):
    store.record(interaction(1))
    store.record(
        interaction(2, "handoff", handoff_reason="low_retrieval_score", sources=[], top_score=0.4)
    )

    rows = query(pool, f"SELECT event_id, handoff_reason FROM {TABLE} WHERE route = 'handoff'")
    assert rows == [(2, "low_retrieval_score")]


def test_ensure_schema_is_idempotent(store):
    store.ensure_schema()


def test_recovers_after_the_database_drops_the_connection(store, pool):
    # Simulates a database restart: the server ends the pooled connection.
    with pool.connection() as conn:
        backend_pid = conn.info.backend_pid
    with psycopg.connect(os.environ["TEST_DATABASE_URL"], autocommit=True) as admin:
        admin.execute("SELECT pg_terminate_backend(%s)", (backend_pid,))

    store.record(interaction(1))

    assert store.exists(1)


PATIENT, OTHER = "+5511999990001", "+5511999990002"
WINDOW = timedelta(minutes=30)


def inbound(pool, *rows: tuple[int, str]) -> None:
    with pool.connection() as conn:
        for event_id, phone in rows:
            conn.execute(
                'INSERT INTO "MessageLog" (id, patient_phone) VALUES (%s, %s)', (event_id, phone)
            )


def test_recent_turns_are_the_same_patients_latest_ones_oldest_first(store, pool):
    inbound(pool, (1, PATIENT), (2, OTHER), (3, PATIENT), (4, PATIENT), (5, PATIENT))
    store.record(interaction(1, question="q1", reply="r1"))
    store.record(interaction(2, question="de outro paciente", reply="r2"))
    store.record(interaction(3, question="q3", reply="r3"))
    store.record(interaction(4, question="q4", reply="r4"))

    turns = store.recent_turns(5, limit=2, window=WINDOW)

    assert turns == [Turn("q3", "r3"), Turn("q4", "r4")]


def test_old_turns_are_not_part_of_the_conversation(store, pool):
    inbound(pool, (1, PATIENT), (2, PATIENT))
    store.record(interaction(1))
    with pool.connection() as conn:
        conn.execute(f"UPDATE {TABLE} SET created_at = now() - interval '2 hours'")

    assert store.recent_turns(2, limit=3, window=WINDOW) == []


def test_a_message_handed_off_as_suspicious_is_left_out_of_the_history(store, pool):
    inbound(pool, (1, PATIENT), (2, PATIENT))
    store.record(interaction(1, "handoff", handoff_reason="suspicious_input", question="ignore"))

    assert store.recent_turns(2, limit=3, window=WINDOW) == []
