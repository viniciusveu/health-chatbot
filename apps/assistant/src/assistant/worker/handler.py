"""Turns one `assistant-question` into one WhatsApp reply.

Kept free of RabbitMQ so it can be tested with fakes. The order of the steps
is what makes the worker safe to run with at-least-once delivery:

1. skip the question if this `event_id` was already answered;
2. answer with the LangGraph agent, and fall back to a human handoff if the
   agent fails (model or database down): the patient always gets a reply;
3. publish the reply, and let a failure propagate so the broker redelivers;
4. record the interaction. A crash between 3 and 4 can repeat an answer,
   which is better than leaving the patient without one.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from assistant.agent.graph import HANDOFF_MESSAGE, HandoffReason, Route
from assistant.worker.contract import AssistantQuestion, send_message_packet
from assistant.worker.interactions import Interaction, InteractionRepository

logger = logging.getLogger(__name__)

Answer = Callable[[str], Mapping[str, Any]]
"""Runs the agent for a question and returns its final state."""

Publish = Callable[[bytes], Awaitable[None]]
"""Publishes a packet to the message worker queue, confirmed by the broker."""


class Outcome(StrEnum):
    ANSWERED = "answered"
    DUPLICATE = "duplicate"


@dataclass(frozen=True)
class _Result:
    reply: str
    route: str
    handoff_reason: str | None
    sources: list[str]
    top_score: float | None


class QuestionHandler:
    def __init__(self, answer: Answer, interactions: InteractionRepository, publish: Publish):
        self._answer = answer
        self._interactions = interactions
        self._publish = publish

    async def handle(self, question: AssistantQuestion) -> Outcome:
        if await self._already_answered(question.event_id):
            logger.info("event_id=%s already answered, skipping", question.event_id)
            return Outcome.DUPLICATE

        result = await self._run_agent(question)
        reply = _with_follow_up(result, question.follow_up)

        await self._publish(send_message_packet(question.contact, reply, question.event_id))
        logger.info(
            "event_id=%s route=%s reason=%s sources=%s",
            question.event_id,
            result.route,
            result.handoff_reason,
            ",".join(result.sources),
        )

        await self._record(question, result, reply)
        return Outcome.ANSWERED

    async def _already_answered(self, event_id: int) -> bool:
        try:
            return await asyncio.to_thread(self._interactions.exists, event_id)
        except Exception:
            # Fail open: a possible duplicate answer beats no answer.
            logger.exception("event_id=%s idempotency check failed", event_id)
            return False

    async def _run_agent(self, question: AssistantQuestion) -> _Result:
        try:
            # The graph is synchronous (LLM and database calls). A thread keeps
            # the event loop free for RabbitMQ heartbeats during slow answers.
            state = await asyncio.to_thread(self._answer, question.question)
        except Exception:
            logger.exception("event_id=%s agent failed, handing off", question.event_id)
            return _Result(
                reply=HANDOFF_MESSAGE,
                route=Route.HANDOFF,
                handoff_reason=HandoffReason.ASSISTANT_ERROR,
                sources=[],
                top_score=None,
            )

        sections = state.get("sections") or []
        return _Result(
            reply=state["reply"],
            route=state["route"],
            handoff_reason=state.get("handoff_reason"),
            sources=list(state.get("sources") or []),
            top_score=max((s.score for s in sections), default=None),
        )

    async def _record(self, question: AssistantQuestion, result: _Result, reply: str) -> None:
        interaction = Interaction(
            event_id=question.event_id,
            question=question.question,
            route=result.route,
            handoff_reason=result.handoff_reason,
            sources=result.sources,
            top_score=result.top_score,
            reply=reply,
        )
        try:
            await asyncio.to_thread(self._interactions.record, interaction)
        except Exception:
            # The patient already has the reply; losing the record only
            # weakens deduplication and reporting for this one message.
            logger.exception("event_id=%s could not record interaction", question.event_id)


def _with_follow_up(result: _Result, follow_up: str | None) -> str:
    # An emergency message must stand alone, without unrelated reminders.
    if not follow_up or result.route == Route.EMERGENCY:
        return result.reply
    return f"{result.reply}\n\n{follow_up}"
