"""LangGraph workflow of the patient assistant.

    START -> guardrails
      emergency terms -> emergency
      asks for human  -> handoff_requested
      otherwise       -> condense -> retrieve
                           top score < threshold -> handoff_low_confidence
                           otherwise             -> generate
                                                      not grounded -> handoff_not_grounded
                                                      grounded     -> respond

`condense` rewrites a follow-up ("e no sábado?") into a standalone question
when the state carries the patient's recent turns; without them, or without a
rewriter, the question goes to retrieval as it is. The guardrails always see
the patient's own words.

Every leaf node ends the run with a message for the patient. Handoffs carry
a reason so the team can see why the assistant did not answer.
"""

import logging
from collections.abc import Callable
from enum import StrEnum
from typing import TypedDict

from langgraph.graph import END, START, StateGraph

from assistant.agent.generator import AnswerGenerator, GeneratedAnswer
from assistant.agent.guardrails import asks_for_human, is_emergency
from assistant.agent.rewriter import QuestionRewriter, Turn
from assistant.knowledge.store import SearchResult

logger = logging.getLogger(__name__)

EMERGENCY_MESSAGE = (
    "Isso pode ser uma emergência. Ligue agora para o SAMU no 192 ou procure o "
    "pronto-socorro mais próximo. Este WhatsApp não atende urgências."
)
HANDOFF_MESSAGE = (
    "Vou encaminhar sua mensagem para a nossa equipe, que responde no horário de "
    "atendimento. Se preferir, ligue no 0500."
)


class Route(StrEnum):
    ANSWERED = "answered"
    HANDOFF = "handoff"
    EMERGENCY = "emergency"


class HandoffReason(StrEnum):
    REQUESTED = "requested_by_patient"
    LOW_CONFIDENCE = "low_retrieval_score"
    NOT_GROUNDED = "answer_not_grounded"
    ASSISTANT_ERROR = "assistant_error"
    """Set by the worker when the graph fails (model or database unavailable)."""
    ASSISTANT_UNAVAILABLE = "assistant_unavailable"
    """Set by the worker when a question waited in the queue past its TTL."""


class AssistantState(TypedDict, total=False):
    question: str
    history: list[Turn]
    """The patient's recent turns, oldest first. Empty or missing: no context."""
    standalone_question: str
    """What retrieval and the answer use: the question, rewritten if it was a follow-up."""
    sections: list[SearchResult]
    draft: GeneratedAnswer
    reply: str
    route: Route
    handoff_reason: HandoffReason
    sources: list[str]


Retriever = Callable[[str], list[SearchResult]]


def build_graph(
    retrieve: Retriever,
    generator: AnswerGenerator,
    score_threshold: float,
    rewriter: QuestionRewriter | None = None,
):
    def guardrails(state: AssistantState) -> AssistantState:
        return {}

    def route_after_guardrails(state: AssistantState) -> str:
        if is_emergency(state["question"]):
            return "emergency"
        if asks_for_human(state["question"]):
            return "handoff_requested"
        return "condense"

    def emergency(state: AssistantState) -> AssistantState:
        return {"reply": EMERGENCY_MESSAGE, "route": Route.EMERGENCY, "sources": []}

    def handoff_requested(state: AssistantState) -> AssistantState:
        return _handoff(HandoffReason.REQUESTED)

    def condense(state: AssistantState) -> AssistantState:
        question = state["question"]
        history = state.get("history") or []
        if not history or rewriter is None:
            return {"standalone_question": question}
        try:
            return {"standalone_question": rewriter.rewrite(question, history)}
        except Exception:
            # The question without context is still worth answering.
            logger.exception("could not rewrite a follow-up, using the message as it is")
            return {"standalone_question": question}

    def retrieve_node(state: AssistantState) -> AssistantState:
        return {"sections": retrieve(state["standalone_question"])}

    def route_after_retrieve(state: AssistantState) -> str:
        sections = state["sections"]
        if not sections or sections[0].score < score_threshold:
            return "handoff_low_confidence"
        return "generate"

    def handoff_low_confidence(state: AssistantState) -> AssistantState:
        return _handoff(HandoffReason.LOW_CONFIDENCE)

    def confident_sections(state: AssistantState) -> list[SearchResult]:
        # Only confident sections reach the model, so it cannot lean on noise.
        return [s for s in state["sections"] if s.score >= score_threshold]

    def generate(state: AssistantState) -> AssistantState:
        return {
            "draft": generator.generate(state["standalone_question"], confident_sections(state))
        }

    def route_after_generate(state: AssistantState) -> str:
        draft = state["draft"]
        retrieved_ids = {s.id for s in confident_sections(state)}
        grounded = (
            draft.answerable
            and bool(draft.cited_ids)
            and set(draft.cited_ids) <= retrieved_ids
            and bool(draft.answer.strip())
        )
        return "respond" if grounded else "handoff_not_grounded"

    def respond(state: AssistantState) -> AssistantState:
        draft = state["draft"]
        cited = [s for s in confident_sections(state) if s.id in set(draft.cited_ids)]
        footer = "; ".join(dict.fromkeys(f"{s.document} > {s.section}" for s in cited))
        return {
            "reply": f"{draft.answer.strip()}\n\nFonte: {footer}",
            "route": Route.ANSWERED,
            "sources": [s.id for s in cited],
        }

    def handoff_not_grounded(state: AssistantState) -> AssistantState:
        return _handoff(HandoffReason.NOT_GROUNDED)

    graph = StateGraph(AssistantState)
    graph.add_node("guardrails", guardrails)
    graph.add_node("emergency", emergency)
    graph.add_node("handoff_requested", handoff_requested)
    graph.add_node("condense", condense)
    graph.add_node("retrieve", retrieve_node)
    graph.add_node("handoff_low_confidence", handoff_low_confidence)
    graph.add_node("generate", generate)
    graph.add_node("respond", respond)
    graph.add_node("handoff_not_grounded", handoff_not_grounded)

    graph.add_edge(START, "guardrails")
    graph.add_conditional_edges(
        "guardrails",
        route_after_guardrails,
        ["emergency", "handoff_requested", "condense"],
    )
    graph.add_edge("condense", "retrieve")
    graph.add_conditional_edges(
        "retrieve", route_after_retrieve, ["handoff_low_confidence", "generate"]
    )
    graph.add_conditional_edges(
        "generate", route_after_generate, ["respond", "handoff_not_grounded"]
    )
    for terminal in (
        "emergency",
        "handoff_requested",
        "handoff_low_confidence",
        "handoff_not_grounded",
        "respond",
    ):
        graph.add_edge(terminal, END)

    return graph.compile()


def _handoff(reason: HandoffReason) -> AssistantState:
    return {
        "reply": HANDOFF_MESSAGE,
        "route": Route.HANDOFF,
        "handoff_reason": reason,
        "sources": [],
    }
