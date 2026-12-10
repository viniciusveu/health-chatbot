from pathlib import Path

import pytest

from assistant.config import REPO_ROOT
from assistant.knowledge.chunking import (
    KnowledgeBaseError,
    chunk_markdown,
    load_knowledge_base,
    slugify,
)

DOC = """# Preparo de exames

> Siga sempre a orientação do seu médico.

## Jejum para exame de sangue

Faça jejum de 8 horas.

## Ultrassom pélvico

Vá com a bexiga cheia.
"""


def test_each_section_becomes_a_chunk_with_a_stable_id():
    chunks = chunk_markdown(DOC, "preparo.md")

    assert [c.id for c in chunks] == [
        "preparo#jejum-para-exame-de-sangue",
        "preparo#ultrassom-pelvico",
    ]
    assert chunks[0].document == "Preparo de exames"
    assert chunks[0].section == "Jejum para exame de sangue"
    assert chunks[0].source == "preparo.md"


def test_text_between_title_and_first_section_applies_to_every_section():
    chunks = chunk_markdown(DOC, "preparo.md")

    assert all("Siga sempre a orientação do seu médico." in c.content for c in chunks)
    assert chunks[1].content.endswith("Vá com a bexiga cheia.")


def test_embedded_text_carries_the_document_and_section_as_context():
    chunk = chunk_markdown(DOC, "preparo.md")[1]

    assert chunk.text.startswith("Preparo de exames > Ultrassom pélvico\n\n")


def test_fingerprint_changes_with_content_and_with_embedding_model():
    chunk = chunk_markdown(DOC, "preparo.md")[0]
    edited = chunk_markdown(DOC.replace("8 horas", "12 horas"), "preparo.md")[0]

    assert chunk.fingerprint("model-a", 768) == chunk.fingerprint("model-a", 768)
    assert chunk.fingerprint("model-a", 768) != edited.fingerprint("model-a", 768)
    assert chunk.fingerprint("model-a", 768) != chunk.fingerprint("model-b", 768)
    assert chunk.fingerprint("model-a", 768) != chunk.fingerprint("model-a", 1536)


@pytest.mark.parametrize(
    ("markdown", "message"),
    [
        ("## Sem título\n\ntexto", "exactly one '# Title'"),
        ("# Título\n\nsó introdução", "no '## Section'"),
        ("# T\n\n## Seção\n\na\n\n## Seção\n\nb", "duplicated section"),
    ],
)
def test_rejects_documents_that_break_the_format(markdown, message):
    with pytest.raises(KnowledgeBaseError, match=message):
        chunk_markdown(markdown, "doc.md")


def test_slugify_removes_accents_and_punctuation():
    assert slugify("Urgências e emergências!") == "urgencias-e-emergencias"


def test_loads_the_whole_repository_knowledge_base(tmp_path: Path):
    chunks = load_knowledge_base(REPO_ROOT / "knowledge-base")

    ids = [c.id for c in chunks]
    assert len(ids) == len(set(ids))
    assert len(chunks) >= 20
    assert not any(c.source.lower() == "readme.md" for c in chunks)


def test_empty_directory_is_an_error(tmp_path: Path):
    with pytest.raises(KnowledgeBaseError):
        load_knowledge_base(tmp_path)
