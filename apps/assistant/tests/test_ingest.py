from assistant.knowledge.chunking import chunk_markdown
from assistant.knowledge.ingest import ingest, plan_ingestion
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
