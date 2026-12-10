import os

import psycopg
import pytest

from assistant.db import open_pool
from assistant.worker.interactions import TABLE, Interaction, InteractionStore

pytestmark = pytest.mark.db


@pytest.fixture
def pool():
    pool = open_pool(os.environ["TEST_DATABASE_URL"], max_size=1)
    with pool.connection() as conn:
        conn.execute(f"DROP TABLE IF EXISTS {TABLE}")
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
