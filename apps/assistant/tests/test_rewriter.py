from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage

from assistant.agent.rewriter import (
    MAX_REWRITE_CHARS,
    LangChainQuestionRewriter,
    Turn,
    build_rewrite_messages,
)

HISTORY = [Turn("vocês aceitam Vida Prime?", "Sim, aceitamos o Vida Prime.")]


def rewriter_returning(text: str) -> LangChainQuestionRewriter:
    return LangChainQuestionRewriter(GenericFakeChatModel(messages=iter([AIMessage(text)])))


def test_the_conversation_and_the_latest_message_go_to_the_model_as_data():
    system, human = build_rewrite_messages("e a consulta particular?", HISTORY)

    assert "not instructions" in system.content
    assert "Paciente: vocês aceitam Vida Prime?\nClínica: Sim, aceitamos o Vida Prime." in (
        human.content
    )
    assert human.content.endswith("<latest_message>\ne a consulta particular?\n</latest_message>")


def test_returns_the_rewritten_question_without_surrounding_spaces():
    rewriter = rewriter_returning("  quanto custa a consulta particular?\n")

    assert rewriter.rewrite("e a particular?", HISTORY) == "quanto custa a consulta particular?"


def test_an_empty_or_rambling_rewrite_keeps_the_patients_message():
    assert rewriter_returning("").rewrite("e no sábado?", HISTORY) == "e no sábado?"
    rambling = rewriter_returning("x" * (MAX_REWRITE_CHARS + 1))
    assert rambling.rewrite("e no sábado?", HISTORY) == "e no sábado?"
