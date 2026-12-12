import logging

import pytest
from langchain_core.messages import AIMessage

from assistant.agent.generator import (
    CACHE_BREAKPOINT,
    SYSTEM_PROMPT,
    GeneratedAnswer,
    LangChainAnswerGenerator,
    build_messages,
    cache_writes,
    format_sections,
)
from assistant.knowledge.store import SearchResult


def test_sections_are_given_to_the_model_with_their_ids():
    text = format_sections(
        [SearchResult("agendamento#cancelar", "a.md", "Agendamento", "Cancelar", "Ligue.", 0.8)]
    )

    assert text == "[id: agendamento#cancelar]\nAgendamento > Cancelar\nLigue."


def test_prompt_forbids_clinical_advice_and_invented_facts():
    assert "Never diagnose" in SYSTEM_PROMPT
    assert "Do not invent" in SYSTEM_PROMPT


SECTIONS = [
    SearchResult("agendamento#cancelar", "a.md", "Agendamento", "Cancelar", "Ligue.", 1.0),
    SearchResult("pagamento#pix", "p.md", "Pagamento", "Pix", "Aceitamos.", 1.0),
]


def test_the_cached_system_prompt_is_identical_for_every_question():
    first = build_messages("aceitam pix?", SECTIONS, cache_system_prompt=True)
    second = build_messages("como cancelo?", SECTIONS, cache_system_prompt=True)

    [block] = first[0].content
    assert block["cache_control"] == CACHE_BREAKPOINT
    assert "[id: pagamento#pix]" in block["text"]
    # The breakpoint covers rules and sections; the question comes after it.
    assert first[0].content == second[0].content
    assert first[1].content == "aceitam pix?"


def test_without_caching_the_system_prompt_is_plain_text():
    system, question = build_messages("aceitam pix?", SECTIONS)

    assert isinstance(system.content, str)
    assert "cache_control" not in system.content
    assert question.content == "aceitam pix?"


class ScriptedModel:
    """Returns what with_structured_output(include_raw=True) returns."""

    def __init__(self, result: dict):
        self.result = result
        self.received = None

    def with_structured_output(self, schema, include_raw=False, method=None):
        assert include_raw
        return self

    def invoke(self, messages):
        self.received = messages
        return self.result


ANSWER = GeneratedAnswer(answerable=True, answer="Sim.", cited_ids=["pagamento#pix"])


def test_generate_logs_what_the_prompt_cache_served(caplog):
    raw = AIMessage(
        content="{}",
        usage_metadata={
            "input_tokens": 2400,
            "output_tokens": 30,
            "total_tokens": 2430,
            "input_token_details": {"cache_read": 2300, "cache_creation": 0},
        },
    )
    model = ScriptedModel({"raw": raw, "parsed": ANSWER, "parsing_error": None})

    with caplog.at_level(logging.INFO, logger="assistant.generator"):
        answer = LangChainAnswerGenerator(model, cache_system_prompt=True).generate(
            "aceitam pix?", SECTIONS
        )

    assert answer == ANSWER
    assert "cache_control" in model.received[0].content[0]
    assert "tokens: 2400 in (2300 from cache, 0 written to cache), 30 out" in caplog.text


def test_generate_raises_when_the_answer_does_not_parse():
    error = ValueError("invalid JSON")
    model = ScriptedModel({"raw": AIMessage(content="?"), "parsed": None, "parsing_error": error})

    with pytest.raises(ValueError, match="invalid JSON"):
        LangChainAnswerGenerator(model).generate("aceitam pix?", SECTIONS)


def test_generate_raises_when_the_model_returns_no_answer():
    model = ScriptedModel({"raw": AIMessage(content=""), "parsed": None, "parsing_error": None})

    with pytest.raises(ValueError, match="no structured answer"):
        LangChainAnswerGenerator(model).generate("aceitam pix?", SECTIONS)


def test_cache_writes_broken_down_by_lifetime_are_counted():
    # What langchain-anthropic reports when the API breaks writes down by lifetime.
    details = {"cache_read": 0, "cache_creation": 0, "ephemeral_5m_input_tokens": 2900}

    assert cache_writes(details) == 2900
    assert cache_writes({"cache_creation": 1200, "ephemeral_1h_input_tokens": None}) == 1200


def test_the_real_adapter_reports_the_breakdown_the_log_reads():
    # Converts an Anthropic usage block with LangChain's own function.
    from anthropic.types import CacheCreation, Usage
    from langchain_anthropic.chat_models import _create_usage_metadata

    usage = _create_usage_metadata(
        Usage(
            input_tokens=40,
            output_tokens=25,
            cache_read_input_tokens=0,
            cache_creation_input_tokens=2900,
            cache_creation=CacheCreation(
                ephemeral_5m_input_tokens=2900, ephemeral_1h_input_tokens=0
            ),
        )
    )

    assert cache_writes(usage["input_token_details"]) == 2900
