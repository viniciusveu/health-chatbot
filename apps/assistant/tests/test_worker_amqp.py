"""Runs the worker against a real RabbitMQ broker, with the agent faked."""

import asyncio
import json
import os
from contextlib import asynccontextmanager

import aio_pika
import pytest

from assistant.worker.contract import (
    ASSISTANT_QUEUE,
    MESSAGE_WORKER_QUEUE,
    nest_queue_arguments,
)
from assistant.worker.handler import QuestionHandler
from assistant.worker.main import Consumer, declare_topology, make_publisher
from tests.fakes import InMemoryInteractions

pytestmark = pytest.mark.amqp

DLQ = f"{ASSISTANT_QUEUE}.dlq"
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


@asynccontextmanager
async def scenario(body: bytes, *, delete_message_worker_queue: bool = False):
    """Starts the topology as the Nest services leave it, runs the worker and
    publishes `body` to the assistant queue, as chatbot-core does."""
    connection = await aio_pika.connect_robust(os.environ["TEST_RABBITMQ_URL"])
    async with connection:
        admin = await connection.channel()
        for name in (ASSISTANT_QUEUE, DLQ, MESSAGE_WORKER_QUEUE):
            await admin.queue_delete(name)
        for name in (ASSISTANT_QUEUE, MESSAGE_WORKER_QUEUE):
            await admin.declare_queue(name, durable=True, arguments=nest_queue_arguments(name))
        if delete_message_worker_queue:
            await admin.queue_delete(MESSAGE_WORKER_QUEUE)

        channel = await connection.channel(on_return_raises=True)
        await channel.set_qos(prefetch_count=1)
        queue = await declare_topology(channel)  # must accept the queue Nest declared
        interactions = InMemoryInteractions()
        consumer = Consumer(
            QuestionHandler(lambda question: STATE, interactions, make_publisher(channel))
        )
        await queue.consume(consumer)

        await admin.default_exchange.publish(aio_pika.Message(body), routing_key=ASSISTANT_QUEUE)
        yield admin, interactions


def test_answers_a_question_published_by_chatbot_core():
    async def run():
        async with scenario(nest_packet("assistant-question", QUESTION)) as (admin, interactions):
            reply = await wait_for_message(admin, MESSAGE_WORKER_QUEUE)

        assert json.loads(reply.body) == {
            "pattern": "send-message",
            "data": {"message": "Sim, 8 horas.", "contact": "+5511999999999", "eventId": 7},
        }
        assert reply.delivery_mode == aio_pika.DeliveryMode.PERSISTENT
        assert 7 in interactions.rows

    asyncio.run(run())


def test_dead_letters_a_message_that_cannot_be_parsed():
    async def run():
        async with scenario(b"{not json") as (admin, interactions):
            dead = await wait_for_message(admin, DLQ)

        assert dead.body == b"{not json"
        assert interactions.rows == {}

    asyncio.run(run())


def test_dead_letters_after_a_retry_when_the_reply_cannot_be_routed():
    async def run():
        question = nest_packet("assistant-question", QUESTION)
        async with scenario(question, delete_message_worker_queue=True) as (admin, interactions):
            dead = await wait_for_message(admin, DLQ)

        assert json.loads(dead.body)["data"]["eventId"] == 7
        assert dead.headers["x-death"][0]["reason"] == "rejected"
        assert interactions.rows == {}

    asyncio.run(run())
