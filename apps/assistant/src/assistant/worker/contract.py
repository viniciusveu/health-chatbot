"""Message contract shared with the NestJS services.

Nest's RabbitMQ transport sends events as JSON `{"pattern": ..., "data": ...}`
straight to a queue (default exchange, routing key = queue name). This module
is the Python side of that contract:

- chatbot-core publishes `assistant-question` to `assistant_queue`
  (libs/shared/src/dtos/assistant-question.dto.ts);
- the assistant answers with `send-message` to `message_worker_queue`
  (libs/shared/src/dtos/message-data.dto.ts), and the message worker sends it
  over WhatsApp.
"""

import json
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

QUESTION_PATTERN = "assistant-question"
SEND_MESSAGE_PATTERN = "send-message"

ASSISTANT_QUEUE = "assistant_queue"
MESSAGE_WORKER_QUEUE = "message_worker_queue"

NEST_MESSAGE_TTL_MS = 120_000


def nest_queue_arguments(queue: str, ttl_ms: int = NEST_MESSAGE_TTL_MS) -> dict[str, Any]:
    """Same arguments as `generateQueueOptions` in libs/shared. RabbitMQ refuses
    to declare an existing queue with different arguments, so both sides must
    agree."""
    return {
        "x-dead-letter-exchange": "",
        "x-dead-letter-routing-key": f"{queue}.dlq",
        "x-message-ttl": ttl_ms,
    }


class InvalidMessageError(ValueError):
    """The message can never be processed, so retrying is pointless."""


class AssistantQuestion(BaseModel):
    model_config = ConfigDict(populate_by_name=True, frozen=True)

    event_id: int = Field(alias="eventId")
    contact: str = Field(pattern=r"^\+\d{8,15}$")
    question: str = Field(min_length=1)
    follow_up: str | None = Field(default=None, alias="followUp")


def parse_question(body: bytes) -> AssistantQuestion:
    try:
        packet = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise InvalidMessageError(f"body is not JSON: {error}") from error

    if not isinstance(packet, dict) or packet.get("pattern") != QUESTION_PATTERN:
        raise InvalidMessageError(f"expected pattern {QUESTION_PATTERN!r}")

    try:
        return AssistantQuestion.model_validate(packet.get("data"))
    except ValidationError as error:
        # Field names and reasons only: the input may hold the patient's data.
        problems = "; ".join(
            f"{'.'.join(map(str, e['loc'])) or 'data'}: {e['msg']}"
            for e in error.errors(include_input=False, include_url=False)
        )
        raise InvalidMessageError(f"invalid {QUESTION_PATTERN} data: {problems}") from None


def send_message_packet(contact: str, message: str, event_id: int) -> bytes:
    """`send-message` event for the message worker. `contact` is already in
    E.164, as chatbot-core sends it."""
    packet = {
        "pattern": SEND_MESSAGE_PATTERN,
        "data": {"message": message, "contact": contact, "eventId": event_id},
    }
    return json.dumps(packet, ensure_ascii=False).encode()
