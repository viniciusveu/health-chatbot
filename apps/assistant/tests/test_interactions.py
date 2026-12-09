import os

import psycopg
import pytest

from assistant.worker.interactions import TABLE, Interaction, InteractionStore

pytestmark = pytest.mark.db


@pytest.fixture
def store():
    connection = psycopg.connect(os.environ["TEST_DATABASE_URL"], autocommit=True)
    connection.execute(f"DROP TABLE IF EXISTS {TABLE}")
    interactions = InteractionStore(connection)
    interactions.ensure_schema()
    yield interactions
    connection.close()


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


def test_the_first_record_wins_on_redelivery(store):
    store.record(interaction(1, reply="primeira"))
    store.record(interaction(1, reply="segunda"))

    row = store._conn.execute(f"SELECT reply, sources FROM {TABLE} WHERE event_id = 1").fetchone()
    assert row == ("primeira", ["preparo-de-exames#jejum"])


def test_handoffs_can_be_listed_for_the_team(store):
    store.record(interaction(1))
    store.record(
        interaction(2, "handoff", handoff_reason="low_retrieval_score", sources=[], top_score=0.4)
    )

    rows = store._conn.execute(
        f"SELECT event_id, handoff_reason FROM {TABLE} WHERE route = 'handoff'"
    ).fetchall()
    assert rows == [(2, "low_retrieval_score")]


def test_ensure_schema_is_idempotent(store):
    store.ensure_schema()
