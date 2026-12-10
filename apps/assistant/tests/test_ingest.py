import logging

from assistant.knowledge.chunking import chunk_markdown
from assistant.knowledge.ingest import (
    index_problem,
    ingest,
    plan_ingestion,
    warn_if_index_stale,
)
from tests.fakes import FakeEmbedder, InMemoryStore

DOC = """# Agendamento

## Como agendar

Pelo WhatsApp ou telefone.

## Como cancelar

Responda "não" ao lembrete.
"""


def test_first_run_embeds_every_chunk():
    store, embedder = InMemoryStore(), FakeEmbedder()

    report = ingest(chunk_markdown(DOC, "agendamento.md"), store, embedder)

    assert (report.embedded, report.unchanged, report.deleted) == (2, 0, 0)
    assert set(store.rows) == {"agendamento#como-agendar", "agendamento#como-cancelar"}


def test_second_run_without_changes_does_not_call_the_embedding_api():
    store, embedder = InMemoryStore(), FakeEmbedder()
    chunks = chunk_markdown(DOC, "agendamento.md")
    ingest(chunks, store, embedder)

    report = ingest(chunks, store, embedder)

    assert (report.embedded, report.unchanged, report.deleted) == (0, 2, 0)
    assert len(embedder.calls) == 1


def test_only_edited_sections_are_embedded_again():
    store, embedder = InMemoryStore(), FakeEmbedder()
    ingest(chunk_markdown(DOC, "agendamento.md"), store, embedder)

    edited = DOC.replace("Pelo WhatsApp ou telefone.", "Pelo WhatsApp, telefone ou site.")
    report = ingest(chunk_markdown(edited, "agendamento.md"), store, embedder)

    assert report.embedded == 1
    assert embedder.calls[-1][0].endswith("Pelo WhatsApp, telefone ou site.")


def test_sections_removed_from_the_markdown_are_deleted():
    store, embedder = InMemoryStore(), FakeEmbedder()
    ingest(chunk_markdown(DOC, "agendamento.md"), store, embedder)

    without_cancel = DOC.split("## Como cancelar")[0]
    report = ingest(chunk_markdown(without_cancel, "agendamento.md"), store, embedder)

    assert report.deleted == 1
    assert set(store.rows) == {"agendamento#como-agendar"}


def test_changing_the_embedding_model_re_embeds_everything():
    chunks = chunk_markdown(DOC, "agendamento.md")
    stored = {c.id: c.fingerprint("old-model", 768) for c in chunks}

    plan = plan_ingestion(chunks, stored, "new-model", 768)

    assert len(plan.to_embed) == 2
    assert plan.unchanged == []


def test_an_index_in_sync_has_no_problem():
    store, embedder = InMemoryStore(), FakeEmbedder()
    chunks = chunk_markdown(DOC, "agendamento.md")
    ingest(chunks, store, embedder)

    assert index_problem(chunks, store, embedder) is None


def test_an_empty_index_was_never_ingested():
    chunks = chunk_markdown(DOC, "agendamento.md")

    assert index_problem(chunks, InMemoryStore(), FakeEmbedder()) == (
        "the knowledge base was never ingested. Run assistant-ingest"
    )


def test_switching_the_embedding_provider_without_ingesting_is_reported():
    store = InMemoryStore()
    chunks = chunk_markdown(DOC, "agendamento.md")
    ingest(chunks, store, FakeEmbedder(model_name="gemini-embedding-001"))

    problem = index_problem(chunks, store, FakeEmbedder(model_name="text-embedding-3-small"))

    assert problem.startswith("no stored section matches text-embedding-3-small")


def test_sections_edited_since_the_last_ingestion_are_reported():
    store, embedder = InMemoryStore(), FakeEmbedder()
    ingest(chunk_markdown(DOC, "agendamento.md"), store, embedder)
    edited = DOC.replace("Pelo WhatsApp ou telefone.", "Pelo site.")

    problem = index_problem(chunk_markdown(edited, "agendamento.md"), store, embedder)

    assert problem == (
        "1 new or changed and 0 removed sections since the last ingestion. Run assistant-ingest"
    )


def test_a_new_embedding_size_needs_a_rebuild():
    store = InMemoryStore()
    chunks = chunk_markdown(DOC, "agendamento.md")
    ingest(chunks, store, FakeEmbedder(dimensions=64))

    problem = index_problem(chunks, store, FakeEmbedder(dimensions=128))

    assert problem.endswith("EMBEDDING_DIMENSIONS=128. Run assistant-ingest --rebuild")


def test_a_stale_index_is_logged_as_a_warning(tmp_path, caplog):
    (tmp_path / "agendamento.md").write_text(DOC, encoding="utf-8")

    with caplog.at_level(logging.WARNING):
        warn_if_index_stale(tmp_path, InMemoryStore(), FakeEmbedder())

    assert "never ingested. Run assistant-ingest from the current knowledge-base/" in caplog.text


def test_a_missing_knowledge_base_does_not_stop_the_caller(tmp_path, caplog):
    with caplog.at_level(logging.WARNING):
        warn_if_index_stale(tmp_path, InMemoryStore(), FakeEmbedder())

    assert "Could not check the knowledge index" in caplog.text


def test_an_unreadable_document_does_not_stop_the_caller(tmp_path, caplog):
    (tmp_path / "agendamento.md").write_bytes(DOC.encode("cp1252"))  # "não" is not UTF-8

    with caplog.at_level(logging.WARNING):
        warn_if_index_stale(tmp_path, InMemoryStore(), FakeEmbedder())

    assert "Could not check the knowledge index" in caplog.text
