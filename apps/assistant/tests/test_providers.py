import re
from typing import ClassVar

import pytest
from pydantic import ValidationError

from assistant.agent import generator as generator_module
from assistant.agent.generator import GeneratedAnswer, LangChainAnswerGenerator
from assistant.config import Settings
from assistant.knowledge.embeddings import GeminiEmbedder, OpenAIEmbedder, make_embedder

PROVIDER_VARIABLES = (
    "CHAT_PROVIDER",
    "CHAT_MODEL",
    "EMBEDDING_PROVIDER",
    "EMBEDDING_MODEL",
    "EMBEDDING_DIMENSIONS",
    "GOOGLE_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "RETRIEVAL_MODE",
)


@pytest.fixture(autouse=True)
def clean_environment(monkeypatch):
    # Settings also reads the process environment, such as a developer's
    # exported key or the variables of the assistant-worker container.
    for name in PROVIDER_VARIABLES:
        monkeypatch.delenv(name, raising=False)


def settings(**env) -> Settings:
    return Settings(_env_file=None, ASSISTANT_DATABASE_URL="postgresql://x", **env)


def test_each_provider_has_a_default_model():
    assert settings().resolved_chat_model == "gemini-3.5-flash-lite"
    assert settings(CHAT_PROVIDER="anthropic").resolved_chat_model == "claude-opus-5-5"
    assert settings(CHAT_PROVIDER="openai").resolved_chat_model == "gpt-6-luna"
    assert settings().resolved_embedding_model == "gemini-embedding-001"
    assert (
        settings(EMBEDDING_PROVIDER="openai").resolved_embedding_model == "text-embedding-3-small"
    )


def test_an_empty_value_means_unset():
    config = settings(CHAT_PROVIDER="anthropic", CHAT_MODEL="", ANTHROPIC_API_KEY=" ")

    assert config.resolved_chat_model == "claude-opus-5-5"
    assert config.anthropic_api_key is None


def test_a_model_left_over_from_another_provider_fails_at_startup():
    message = re.escape("CHAT_MODEL=gemini-3.5-flash-lite belongs to gemini")
    with pytest.raises(ValidationError, match=message):
        settings(CHAT_PROVIDER="anthropic", CHAT_MODEL="gemini-3.5-flash-lite")


@pytest.mark.parametrize(
    ("env", "message"),
    [
        ({"CHAT_PROVIDER": "anthropic", "CHAT_MODEL": "o3"}, "CHAT_MODEL=o3 belongs to openai"),
        (
            {"EMBEDDING_MODEL": "text-embedding-3-small"},
            "EMBEDDING_MODEL=text-embedding-3-small belongs to openai",
        ),
        (
            {"EMBEDDING_PROVIDER": "openai", "EMBEDDING_MODEL": "models/gemini-embedding-001"},
            "belongs to gemini",
        ),
    ],
)
def test_models_of_other_providers_are_recognized(env, message):
    with pytest.raises(ValidationError, match=re.escape(message)):
        settings(**env)


def test_provider_names_are_lenient_like_in_chatbot_core():
    assert settings(CHAT_PROVIDER=" Anthropic ").chat_provider == "anthropic"
    assert settings(CHAT_PROVIDER="", EMBEDDING_PROVIDER=" ").chat_provider == "gemini"
    assert settings(EMBEDDING_PROVIDER="").embedding_provider == "gemini"


def test_embedding_sizes_the_model_cannot_produce_fail_at_startup():
    with pytest.raises(ValidationError, match="out of range for text-embedding-3-small"):
        settings(EMBEDDING_PROVIDER="openai", EMBEDDING_DIMENSIONS="3072")
    with pytest.raises(ValidationError, match="has a fixed size"):
        settings(EMBEDDING_PROVIDER="openai", EMBEDDING_MODEL="text-embedding-ada-002")

    large = settings(
        EMBEDDING_PROVIDER="openai",
        EMBEDDING_MODEL="text-embedding-3-large",
        EMBEDDING_DIMENSIONS="3072",
    )
    assert large.embedding_dimensions == 3072


def test_anthropic_has_no_embeddings():
    with pytest.raises(ValidationError):
        settings(EMBEDDING_PROVIDER="anthropic")


class RecordingChatModel:
    instances: ClassVar[list[RecordingChatModel]] = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.method = None
        RecordingChatModel.instances.append(self)

    def with_structured_output(self, schema, method=None, include_raw=False):
        self.method = method
        self.include_raw = include_raw
        return self


@pytest.fixture
def recorded(monkeypatch):
    import langchain_anthropic
    import langchain_openai

    RecordingChatModel.instances = []
    monkeypatch.setattr(langchain_anthropic, "ChatAnthropic", RecordingChatModel)
    monkeypatch.setattr(langchain_openai, "ChatOpenAI", RecordingChatModel)
    return RecordingChatModel.instances


def test_claude_uses_native_structured_outputs_and_refusal_fallbacks(recorded):
    generator_module.make_answer_generator(
        settings(CHAT_PROVIDER="anthropic", ANTHROPIC_API_KEY="sk-test")
    )

    [llm] = recorded
    assert llm.method == "json_schema"  # Opus 5.5 rejects forced tool use
    assert llm.kwargs["model"] == "claude-opus-5-5"
    assert llm.kwargs["betas"] == ["server-side-fallback-2026-07-01"]
    assert llm.kwargs["model_kwargs"] == {"fallbacks": "default"}
    assert "temperature" not in llm.kwargs
    assert llm.kwargs["effort"] == "low"


@pytest.mark.parametrize(("mode", "cached"), [("full_context", True), ("vector", False)])
def test_claude_caches_the_prompt_only_when_it_repeats(recorded, mode, cached):
    generator = generator_module.make_answer_generator(
        settings(CHAT_PROVIDER="anthropic", ANTHROPIC_API_KEY="sk-test", RETRIEVAL_MODE=mode)
    )

    assert generator._cache_system_prompt is cached


@pytest.mark.parametrize("provider", ["anthropic", "openai"])
def test_one_slow_answer_cannot_expire_the_questions_behind_it(recorded, provider):
    generator_module.make_answer_generator(
        settings(CHAT_PROVIDER=provider, ANTHROPIC_API_KEY="sk-test", OPENAI_API_KEY="sk-test")
    )

    [llm] = recorded
    attempts = llm.kwargs["max_retries"] + 1
    assert attempts * llm.kwargs["timeout"] < 120  # assistant_queue TTL, in seconds


def test_openai_does_not_store_questions(recorded):
    generator_module.make_answer_generator(
        settings(CHAT_PROVIDER="openai", OPENAI_API_KEY="sk-test", CHAT_MODEL="gpt-6.2-astra")
    )

    [llm] = recorded
    assert llm.kwargs["model"] == "gpt-6.2-astra"
    assert llm.kwargs["store"] is False
    assert llm.kwargs["use_responses_api"] is True
    assert llm.kwargs["reasoning_effort"] == "low"
    assert llm.method == "json_schema"


@pytest.mark.parametrize(
    ("provider", "key"), [("anthropic", "ANTHROPIC_API_KEY"), ("openai", "OPENAI_API_KEY")]
)
def test_a_provider_without_its_key_fails_at_startup(provider, key):
    with pytest.raises(ValueError, match=f"{key} is required for CHAT_PROVIDER={provider}"):
        generator_module.make_answer_generator(settings(CHAT_PROVIDER=provider))


@pytest.mark.parametrize("provider", ["anthropic", "openai"])
def test_the_real_chat_models_accept_the_configuration(provider):
    # Builds the LangChain objects for real, without calling any API.
    generator = generator_module.make_answer_generator(
        settings(CHAT_PROVIDER=provider, ANTHROPIC_API_KEY="sk-test", OPENAI_API_KEY="sk-test")
    )

    assert isinstance(generator, LangChainAnswerGenerator)


class FakeOpenAIEmbeddings:
    def embed_documents(self, texts):
        return [[3.0, 4.0] for _ in texts]

    def embed_query(self, text):
        return [0.0, 2.0]


def test_openai_vectors_are_normalized():
    embedder = OpenAIEmbedder("text-embedding-3-small", 2, "sk-test", client=FakeOpenAIEmbeddings())

    assert embedder.embed_documents(["a"]) == [pytest.approx([0.6, 0.8])]
    assert embedder.embed_query("q") == pytest.approx([0.0, 1.0])


def test_make_embedder_follows_the_provider():
    assert isinstance(make_embedder(settings(GOOGLE_API_KEY="k")), GeminiEmbedder)

    openai = make_embedder(settings(EMBEDDING_PROVIDER="openai", OPENAI_API_KEY="sk-test"))
    assert isinstance(openai, OpenAIEmbedder)
    assert (openai.model_name, openai.dimensions) == ("text-embedding-3-small", 768)

    with pytest.raises(ValueError, match="OPENAI_API_KEY is required for EMBEDDING_PROVIDER"):
        make_embedder(settings(EMBEDDING_PROVIDER="openai"))


def test_generated_answer_schema_is_unchanged():
    assert set(GeneratedAnswer.model_fields) == {"answerable", "answer", "cited_ids"}


def test_the_cache_breakpoint_reaches_the_claude_request():
    # Formats a real request with LangChain's Anthropic adapter, without calling the API.
    from langchain_anthropic import ChatAnthropic

    from assistant.agent.generator import build_messages
    from assistant.config import REPO_ROOT
    from assistant.knowledge.retrieval import full_context_sections

    sections = full_context_sections(REPO_ROOT / "knowledge-base")
    llm = ChatAnthropic(model="claude-opus-5-5", api_key="sk-test", max_tokens=16_000)
    payload = llm._get_request_payload(
        build_messages("aceitam pix?", sections, cache_system_prompt=True)
    )

    [system] = payload["system"]
    assert system["cache_control"] == {"type": "ephemeral"}
    assert all(f"[id: {s.id}]" in system["text"] for s in sections)
    assert payload["messages"] == [{"role": "user", "content": "aceitam pix?"}]
