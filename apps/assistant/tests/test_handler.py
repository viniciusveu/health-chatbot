import asyncio
import json
from datetime import timedelta

import pytest

from assistant.agent.graph import EMERGENCY_MESSAGE, HANDOFF_MESSAGE, HandoffReason
from assistant.agent.rewriter import Turn
from assistant.knowledge.store import SearchResult
from assistant.worker.contract import AssistantQuestion
from assistant.worker.handler import HistoryPolicy, Outcome, QuestionHandler
from tests.fakes import InMemoryInteractions, RecordingPublisher

QUESTION = AssistantQuestion(event_id=7, contact="+5511999999999", question="Precisa de jejum?")
ANSWERED_STATE = {
    "reply": "Sim, 8 horas.\n\nFonte: Preparo > Jejum",
    "route": "answered",
    "sources": ["preparo-de-exames#jejum"],
    "sections": [
        SearchResult("preparo-de-exames#jejum", "p.md", "Preparo", "Jejum", "...", 0.71),
        SearchResult("agendamento#horarios", "a.md", "Agendamento", "Horários", "...", 0.82),
    ],
}


class FakeAgent:
    def __init__(self, state=None, error: Exception | None = None):
        self.state = state or ANSWERED_STATE
        self.error = error
        self.questions: list[str] = []
        self.histories: list = []

    def __call__(self, question: str, history=()):
        self.questions.append(question)
        self.histories.append(list(history))
        if self.error:
            raise self.error
        return self.state


def make(agent=None, interactions=None, publisher=None, history=None):
    agent = agent or FakeAgent()
    interactions = interactions or InMemoryInteractions()
    publisher = publisher or RecordingPublisher()
    handler = QuestionHandler(agent, interactions, publisher, history or HistoryPolicy())
    return handler, agent, interactions, publisher


def sent(publisher: RecordingPublisher) -> list[dict]:
    return [json.loads(body)["data"] for body in publisher.packets]


def test_answers_and_records_the_interaction():
    handler, agent, interactions, publisher = make()

    assert asyncio.run(handler.handle(QUESTION)) is Outcome.ANSWERED

    assert agent.questions == ["Precisa de jejum?"]
    assert sent(publisher) == [
        {"message": ANSWERED_STATE["reply"], "contact": "+5511999999999", "eventId": 7}
    ]
    record = interactions.rows[7]
    assert record.route == "answered"
    assert record.handoff_reason is None
    assert record.sources == ["preparo-de-exames#jejum"]
    assert record.top_score == pytest.approx(0.82)


def test_a_redelivered_question_is_not_answered_twice():
    handler, agent, _, publisher = make()

    asyncio.run(handler.handle(QUESTION))
    assert asyncio.run(handler.handle(QUESTION)) is Outcome.DUPLICATE

    assert len(agent.questions) == 1
    assert len(publisher.packets) == 1


def test_appends_the_follow_up_from_chatbot_core():
    handler, _, _, publisher = make()
    question = QUESTION.model_copy(update={"follow_up": "Para confirmar, responda sim ou não."})

    asyncio.run(handler.handle(question))

    assert sent(publisher)[0]["message"].endswith("\n\nPara confirmar, responda sim ou não.")


def test_an_emergency_message_stands_alone():
    emergency = {"reply": EMERGENCY_MESSAGE, "route": "emergency", "sources": []}
    handler, _, interactions, publisher = make(agent=FakeAgent(emergency))
    question = QUESTION.model_copy(update={"follow_up": "Para confirmar, responda sim ou não."})

    asyncio.run(handler.handle(question))

    assert sent(publisher)[0]["message"] == EMERGENCY_MESSAGE
    assert interactions.rows[7].top_score is None


def test_hands_off_to_a_human_when_the_agent_fails():
    handler, _, interactions, publisher = make(agent=FakeAgent(error=TimeoutError("gemini")))

    assert asyncio.run(handler.handle(QUESTION)) is Outcome.ANSWERED

    assert sent(publisher)[0]["message"] == HANDOFF_MESSAGE
    assert interactions.rows[7].route == "handoff"
    assert interactions.rows[7].handoff_reason == "assistant_error"


def test_still_answers_when_the_idempotency_check_fails():
    interactions = InMemoryInteractions()
    interactions.fail_exists = True
    handler, _, _, publisher = make(interactions=interactions)

    assert asyncio.run(handler.handle(QUESTION)) is Outcome.ANSWERED
    assert len(publisher.packets) == 1


def test_a_failed_record_does_not_fail_the_delivery():
    interactions = InMemoryInteractions()
    interactions.fail_record = True
    handler, _, _, publisher = make(interactions=interactions)

    assert asyncio.run(handler.handle(QUESTION)) is Outcome.ANSWERED
    assert len(publisher.packets) == 1


def test_a_failed_publish_propagates_so_the_broker_redelivers():
    handler, _, interactions, _ = make(publisher=RecordingPublisher(ConnectionError("closed")))

    with pytest.raises(ConnectionError):
        asyncio.run(handler.handle(QUESTION))

    assert interactions.rows == {}


def test_an_incomplete_agent_state_is_handed_off():
    handler, _, interactions, publisher = make(agent=FakeAgent({"route": "answered"}))

    assert asyncio.run(handler.handle(QUESTION)) is Outcome.ANSWERED

    assert sent(publisher)[0]["message"] == HANDOFF_MESSAGE
    assert interactions.rows[7].handoff_reason == "assistant_error"


def test_a_failed_agent_still_sends_the_emergency_message():
    handler, _, interactions, publisher = make(agent=FakeAgent(error=TimeoutError("gemini")))
    question = QUESTION.model_copy(update={"question": "Estou com dor no peito"})

    asyncio.run(handler.handle(question))

    assert sent(publisher)[0]["message"] == EMERGENCY_MESSAGE
    assert interactions.rows[7].route == "emergency"


def test_an_unanswered_question_gets_a_handoff_without_the_agent():
    handler, agent, interactions, publisher = make()
    question = QUESTION.model_copy(update={"follow_up": "Para confirmar, responda sim ou não."})

    outcome = asyncio.run(handler.handle_unanswered(question, HandoffReason.ASSISTANT_UNAVAILABLE))

    assert outcome is Outcome.ANSWERED
    assert agent.questions == []
    assert sent(publisher)[0]["message"] == (
        f"{HANDOFF_MESSAGE}\n\nPara confirmar, responda sim ou não."
    )
    assert interactions.rows[7].route == "handoff"
    assert interactions.rows[7].handoff_reason == "assistant_unavailable"


def test_an_unanswered_emergency_gets_the_emergency_message_alone():
    handler, _, _, publisher = make()
    question = QUESTION.model_copy(
        update={"question": "minha mãe desmaiou", "follow_up": "Para confirmar, responda sim."}
    )

    asyncio.run(handler.handle_unanswered(question, HandoffReason.ASSISTANT_UNAVAILABLE))

    assert sent(publisher)[0]["message"] == EMERGENCY_MESSAGE


def test_an_unanswered_question_that_was_answered_is_skipped():
    handler, _, _, publisher = make()

    asyncio.run(handler.handle(QUESTION))
    outcome = asyncio.run(handler.handle_unanswered(QUESTION, HandoffReason.ASSISTANT_ERROR))

    assert outcome is Outcome.DUPLICATE
    assert len(publisher.packets) == 1


EARLIER = Turn("vocês abrem no sábado?", "Sim, das 8h às 12h.\n\nFonte: Atendimento > Horário")


def test_gives_the_agent_the_patients_recent_turns():
    window = timedelta(minutes=30)
    interactions = InMemoryInteractions(turns=[EARLIER])
    handler, agent, _, _ = make(
        interactions=interactions, history=HistoryPolicy(turns=3, window=window)
    )

    asyncio.run(handler.handle(QUESTION))

    assert interactions.turn_requests == [(7, 3, window)]
    assert agent.histories == [[EARLIER]]


def test_answers_without_history_when_it_cannot_be_read():
    interactions = InMemoryInteractions(turns=[EARLIER])
    interactions.fail_turns = True
    handler, agent, _, publisher = make(interactions=interactions, history=HistoryPolicy(turns=3))

    assert asyncio.run(handler.handle(QUESTION)) is Outcome.ANSWERED

    assert agent.histories == [[]]
    assert sent(publisher)[0]["message"] == ANSWERED_STATE["reply"]


def test_history_is_not_read_when_turned_off():
    interactions = InMemoryInteractions(turns=[EARLIER])
    handler, agent, _, _ = make(interactions=interactions)

    asyncio.run(handler.handle(QUESTION))

    assert interactions.turn_requests == []
    assert agent.histories == [[]]
