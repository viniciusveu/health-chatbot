import os

import pytest
from psycopg import sql

from assistant.knowledge.chunking import chunk_markdown
from assistant.knowledge.ingest import index_problem, ingest
from assistant.knowledge.store import TABLE, KnowledgeStore
from tests.fakes import FakeEmbedder

pytestmark = pytest.mark.db

DOC = """# Clínica

## Estacionamento

Há estacionamento conveniado no subsolo com duas horas grátis.

## Formas de pagamento

Aceitamos pix, débito e crédito.

## Horário de atendimento

Segunda a sexta das 7h às 20h.
"""


@pytest.fixture
def store():
    embedder = FakeEmbedder()
    knowledge_store = KnowledgeStore.connect(os.environ["TEST_DATABASE_URL"], embedder.dimensions)
    knowledge_store.ensure_schema(rebuild=True)
    yield knowledge_store
    knowledge_store.close()


def test_search_ranks_the_most_similar_section_first(store):
    embedder = FakeEmbedder()
    ingest(chunk_markdown(DOC, "clinica.md"), store, embedder)

    results = store.search(embedder.embed_query("posso pagar com pix?"), limit=2)

    assert results[0].id == "clinica#formas-de-pagamento"
    assert results[0].score > results[1].score
    assert -1.0 <= results[1].score <= 1.0
    assert results[0].document == "Clínica"


def test_sync_is_incremental_and_deletes_removed_sections(store):
    embedder = FakeEmbedder()
    ingest(chunk_markdown(DOC, "clinica.md"), store, embedder)
    first = store.fingerprints()

    shorter = DOC.split("## Horário de atendimento")[0]
    report = ingest(chunk_markdown(shorter, "clinica.md"), store, embedder)

    assert report.deleted == 1
    assert report.embedded == 0
    assert store.fingerprints() == {
        key: value for key, value in first.items() if key != "clinica#horario-de-atendimento"
    }


def test_ensure_schema_is_idempotent(store):
    store.ensure_schema()
    store.ensure_schema()

    assert store.fingerprints() == {}


def test_ingested_chunks_are_visible_to_other_connections(store):
    embedder = FakeEmbedder()
    ingest(chunk_markdown(DOC, "clinica.md"), store, embedder)

    other = KnowledgeStore.connect(os.environ["TEST_DATABASE_URL"], embedder.dimensions)
    try:
        assert len(other.fingerprints()) == 3
    finally:
        other.close()


def test_the_stored_vector_size_comes_from_the_table(store):
    assert store.stored_dimensions() == FakeEmbedder().dimensions

    with store._pool.connection() as conn:
        conn.execute(sql.SQL("DROP TABLE {}").format(sql.Identifier(TABLE)))

    assert store.stored_dimensions() is None
    problem = index_problem(chunk_markdown(DOC, "clinica.md"), store, FakeEmbedder())
    assert problem == "the knowledge base was never ingested. Run assistant-ingest"
