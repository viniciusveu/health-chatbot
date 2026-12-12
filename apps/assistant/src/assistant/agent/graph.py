"""LangGraph workflow of the patient assistant.

    START -> guardrails
      emergency terms -> emergency
      asks for human  -> handoff_requested
      prompt injection -> handoff_suspicious
      otherwise       -> retrieve
                           top score < threshold -> handoff_low_confidence
                           otherwise             -> generate
                                                      not grounded -> handoff_not_grounded
                                                      grounded     -> respond

Every leaf node ends the run with a message for the patient. Handoffs carry
a reason so the team can see why the assistant did not answer.
"""

from collections.abc import Callable
from enum import StrEnum
from typing import TypedDict

from langgraph.graph import END, START, StateGraph

from assistant.agent.generator import AnswerGenerator, GeneratedAnswer
from assistant.agent.guardrails import asks_for_human, is_emergency, looks_like_injection
from assistant.knowledge.store import SearchResult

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
    SUSPICIOUS_INPUT = "suspicious_input"
    """The message tries to change the assistant's rules or role."""
    LOW_CONFIDENCE = "low_retrieval_score"
    NOT_GROUNDED = "answer_not_grounded"
    ASSISTANT_ERROR = "assistant_error"
    """Set by the worker when the graph fails (model or database unavailable)."""
    ASSISTANT_UNAVAILABLE = "assistant_unavailable"
    """Set by the worker when a question waited in the queue past its TTL."""


class AssistantState(TypedDict, total=False):
    question: str
    sections: list[SearchResult]
    draft: GeneratedAnswer
    reply: str
    route: Route
    handoff_reason: HandoffReason
    sources: list[str]


Retriever = Callable[[str], list[SearchResult]]


def build_graph(retrieve: Retriever, generator: AnswerGenerator, score_threshold: float):
    def guardrails(state: AssistantState) -> AssistantState:
        return {}

    def route_after_guardrails(state: AssistantState) -> str:
        if is_emergency(state["question"]):
            return "emergency"
        if asks_for_human(state["question"]):
            return "handoff_requested"
        if looks_like_injection(state["question"]):
            return "handoff_suspicious"
        return "retrieve"

    def emergency(state: AssistantState) -> AssistantState:
        return {"reply": EMERGENCY_MESSAGE, "route": Route.EMERGENCY, "sources": []}

    def handoff_requested(state: AssistantState) -> AssistantState:
        return _handoff(HandoffReason.REQUESTED)

    def handoff_suspicious(state: AssistantState) -> AssistantState:
        return _handoff(HandoffReason.SUSPICIOUS_INPUT)

    def retrieve_node(state: AssistantState) -> AssistantState:
        return {"sections": retrieve(state["question"])}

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
        return {"draft": generator.generate(state["question"], confident_sections(state))}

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
    graph.add_node("handoff_suspicious", handoff_suspicious)
    graph.add_node("retrieve", retrieve_node)
    graph.add_node("handoff_low_confidence", handoff_low_confidence)
    graph.add_node("generate", generate)
    graph.add_node("respond", respond)
    graph.add_node("handoff_not_grounded", handoff_not_grounded)

    graph.add_edge(START, "guardrails")
    graph.add_conditional_edges(
        "guardrails",
        route_after_guardrails,
        ["emergency", "handoff_requested", "handoff_suspicious", "retrieve"],
    )
    graph.add_conditional_edges(
        "retrieve", route_after_retrieve, ["handoff_low_confidence", "generate"]
    )
    graph.add_conditional_edges(
        "generate", route_after_generate, ["respond", "handoff_not_grounded"]
    )
    for terminal in (
        "emergency",
        "handoff_requested",
        "handoff_suspicious",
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
