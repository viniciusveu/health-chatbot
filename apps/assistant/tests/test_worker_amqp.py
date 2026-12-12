"""Runs the worker against a real RabbitMQ broker, with the agent faked."""

import asyncio
import json
import os
from contextlib import asynccontextmanager

import aio_pika
import pytest

from assistant.agent.graph import HANDOFF_MESSAGE
from assistant.worker.contract import (
    ASSISTANT_QUEUE,
    MESSAGE_WORKER_QUEUE,
    nest_queue_arguments,
)
from assistant.worker.handler import QuestionHandler
from assistant.worker.main import (
    DEAD_LETTER_QUEUE,
    PARKED_QUEUE,
    Consumer,
    declare_topology,
    make_publisher,
    process_dead_letter,
    process_question,
)
from tests.fakes import InMemoryInteractions

pytestmark = pytest.mark.amqp

QUESTION = {"eventId": 7, "contact": "+5511999999999", "question": "Precisa de jejum?"}
STATE = {"reply": "Sim, 8 horas.", "route": "answered", "sources": ["preparo#jejum"]}


def nest_packet(pattern: str, data) -> bytes:
    return json.dumps({"pattern": pattern, "data": data}).encode()


async def wait_for_message(channel, queue_name: str, timeout: float = 5.0):
    queue = await channel.get_queue(queue_name, ensure=False)
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        message = await queue.get(fail=False)
        if message is not None:
            await message.ack()
            return message
        await asyncio.sleep(0.05)
    raise AssertionError(f"nothing arrived on {queue_name}")


async def wait_for_record(interactions, event_id: int, timeout: float = 5.0):
    """The worker records the interaction after it publishes the reply (see
    QuestionHandler), so the reply can arrive first. Leaving the scenario then
    would close the channel under the worker before it records."""
    deadline = asyncio.get_running_loop().time() + timeout
    while event_id not in interactions.rows:
        if asyncio.get_running_loop().time() >= deadline:
            raise AssertionError(f"event {event_id} was not recorded")
        await asyncio.sleep(0.01)
    return interactions.rows[event_id]


@asynccontextmanager
async def scenario(
    message: aio_pika.Message,
    *,
    delete_message_worker_queue: bool = False,
    consume_questions: bool = True,
):
    """Starts the topology as the Nest services leave it, runs the worker and
    publishes `message` to the assistant queue, as chatbot-core does."""
    connection = await aio_pika.connect_robust(os.environ["TEST_RABBITMQ_URL"])
    async with connection:
        admin = await connection.channel()
        for name in (ASSISTANT_QUEUE, DEAD_LETTER_QUEUE, PARKED_QUEUE, MESSAGE_WORKER_QUEUE):
            await admin.queue_delete(name)
        for name in (ASSISTANT_QUEUE, MESSAGE_WORKER_QUEUE):
            await admin.declare_queue(name, durable=True, arguments=nest_queue_arguments(name))
        if delete_message_worker_queue:
            await admin.queue_delete(MESSAGE_WORKER_QUEUE)

        channel = await connection.channel(on_return_raises=True)
        await channel.set_qos(prefetch_count=1)
        # Must accept the queue Nest declared.
        questions, dead_letters = await declare_topology(channel)
        interactions = InMemoryInteractions()
        handler = QuestionHandler(
            lambda question, history: STATE, interactions, make_publisher(channel)
        )
        if consume_questions:
            await questions.consume(Consumer(process_question, handler))
        await dead_letters.consume(Consumer(process_dead_letter, handler))

        await admin.default_exchange.publish(message, routing_key=ASSISTANT_QUEUE)
        yield admin, interactions


def test_answers_a_question_published_by_chatbot_core():
    async def run():
        question = aio_pika.Message(nest_packet("assistant-question", QUESTION))
        async with scenario(question) as (admin, interactions):
            reply = await wait_for_message(admin, MESSAGE_WORKER_QUEUE)
            await wait_for_record(interactions, 7)

        assert json.loads(reply.body) == {
            "pattern": "send-message",
            "data": {"message": "Sim, 8 horas.", "contact": "+5511999999999", "eventId": 7},
        }
        assert reply.delivery_mode == aio_pika.DeliveryMode.PERSISTENT

    asyncio.run(run())


def test_parks_a_message_that_cannot_be_parsed():
    async def run():
        async with scenario(aio_pika.Message(b"{not json")) as (admin, interactions):
            parked = await wait_for_message(admin, PARKED_QUEUE)

        assert parked.body == b"{not json"
        assert [death["queue"] for death in parked.headers["x-death"]] == [
            DEAD_LETTER_QUEUE,
            ASSISTANT_QUEUE,
        ]
        assert interactions.rows == {}

    asyncio.run(run())


def test_parks_the_question_when_not_even_the_handoff_can_be_routed():
    async def run():
        question = aio_pika.Message(nest_packet("assistant-question", QUESTION))
        async with scenario(question, delete_message_worker_queue=True) as (admin, interactions):
            parked = await wait_for_message(admin, PARKED_QUEUE)

        assert json.loads(parked.body)["data"]["eventId"] == 7
        assert {death["reason"] for death in parked.headers["x-death"]} == {"rejected"}
        assert interactions.rows == {}

    asyncio.run(run())


def test_hands_off_a_question_that_expired_in_the_queue():
    async def run():
        # No question consumer, as when the worker is down or busy: the
        # question expires and the dead-letter consumer hands it off.
        question = aio_pika.Message(nest_packet("assistant-question", QUESTION), expiration=0.1)
        async with scenario(question, consume_questions=False) as (admin, interactions):
            reply = await wait_for_message(admin, MESSAGE_WORKER_QUEUE)
            interaction = await wait_for_record(interactions, 7)

        assert json.loads(reply.body)["data"]["message"] == HANDOFF_MESSAGE
        assert interaction.handoff_reason == "assistant_unavailable"

    asyncio.run(run())
