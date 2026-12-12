import pytest

from assistant.config import REPO_ROOT, Settings
from assistant.knowledge import retrieval as retrieval_module
from assistant.knowledge.chunking import KnowledgeBaseError, load_knowledge_base
from assistant.knowledge.retrieval import (
    FULL_CONTEXT_SCORE,
    full_context_retrieval,
    full_context_sections,
    open_retrieval,
)

KNOWLEDGE_BASE = REPO_ROOT / "knowledge-base"


def write_document(directory, name: str, sections: int, body: str = "Texto.") -> None:
    parts = [f"# {name}"] + [f"## Seção {i}\n\n{body}" for i in range(sections)]
    (directory / f"{name}.md").write_text("\n\n".join(parts), encoding="utf-8")


def test_full_context_gives_every_section_of_the_knowledge_base_in_a_stable_order():
    sections = full_context_sections(KNOWLEDGE_BASE)

    assert [s.id for s in sections] == [c.id for c in load_knowledge_base(KNOWLEDGE_BASE)]
    assert {s.score for s in sections} == {FULL_CONTEXT_SCORE}
    # Same list for any question, so the prompt is byte-identical between questions.
    retrieval = full_context_retrieval(KNOWLEDGE_BASE)
    assert retrieval.retrieve("tem estacionamento?") == retrieval.retrieve("aceitam pix?")
    assert retrieval.score_threshold is None


def test_a_knowledge_base_too_large_for_the_prompt_fails_at_startup(tmp_path, monkeypatch):
    write_document(tmp_path, "grande", sections=3, body="x" * 50)
    monkeypatch.setattr(retrieval_module, "FULL_CONTEXT_MAX_CHARS", 100)

    with pytest.raises(KnowledgeBaseError, match="Use RETRIEVAL_MODE=vector"):
        full_context_sections(tmp_path)


def test_full_context_needs_no_embeddings_key_nor_database(monkeypatch):
    for name in ("GOOGLE_API_KEY", "OPENAI_API_KEY", "EMBEDDING_PROVIDER", "RETRIEVAL_MODE"):
        monkeypatch.delenv(name, raising=False)
    settings = Settings(
        _env_file=None,
        ASSISTANT_DATABASE_URL="postgresql://unreachable",
        RETRIEVAL_MODE="full_context",
        CHAT_PROVIDER="anthropic",
        ANTHROPIC_API_KEY="sk-test",
    )

    def no_embedder(_settings):
        raise AssertionError("full_context must not build an embedder")

    monkeypatch.setattr(retrieval_module, "make_embedder", no_embedder)
    with open_retrieval(settings) as retrieval:
        sections = retrieval.retrieve("qualquer pergunta")

    assert len(sections) == len(load_knowledge_base(KNOWLEDGE_BASE))
    assert retrieval.summary.startswith(f"full context: {len(sections)} sections")


def test_retrieval_mode_is_lenient_and_rejects_unknown_values():
    def settings(value: str) -> Settings:
        return Settings(
            _env_file=None, ASSISTANT_DATABASE_URL="postgresql://x", RETRIEVAL_MODE=value
        )

    assert settings(" Full_Context ").retrieval_mode == "full_context"
    assert settings("").retrieval_mode == "vector"
    with pytest.raises(ValueError):
        settings("keyword")
