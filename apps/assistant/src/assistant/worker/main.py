"""RabbitMQ worker that answers patients on WhatsApp.

    uv run assistant-worker

chatbot-core publishes free-text questions to `assistant_queue`; this worker
answers each one with the LangGraph agent and publishes the reply to
`message_worker_queue`, which sends it through Twilio.

Delivery guarantees:
- a question is acknowledged only after the reply is confirmed by the broker
  (publisher confirms), so a crash means redelivery, not a lost question;
- a failed question is requeued once, then dead-lettered to
  `assistant_queue.dlq`, so one bad message cannot block the queue;
- an unroutable reply (no message worker queue) raises instead of vanishing.
"""

import asyncio
import contextlib
import logging
import signal

import aio_pika
import psycopg
from aio_pika.abc import AbstractChannel, AbstractIncomingMessage, AbstractQueue

from assistant.agent.generator import GeminiAnswerGenerator
from assistant.agent.graph import build_graph
from assistant.config import Settings
from assistant.knowledge.embeddings import GeminiEmbedder
from assistant.knowledge.store import KnowledgeStore
from assistant.worker.contract import (
    ASSISTANT_QUEUE,
    MESSAGE_WORKER_QUEUE,
    InvalidMessageError,
    nest_queue_arguments,
    parse_question,
)
from assistant.worker.handler import Publish, QuestionHandler
from assistant.worker.interactions import InteractionStore

logger = logging.getLogger("assistant.worker")

PREFETCH = 1
"""One question at a time per worker. Scale out by running more replicas:
RabbitMQ spreads the queue across competing consumers."""

SHUTDOWN_GRACE_SECONDS = 8.0
"""Time to finish the answer in progress on SIGTERM (Docker waits 10 s)."""


async def declare_topology(channel: AbstractChannel) -> AbstractQueue:
    # Dead letters (bad messages, repeated failures, expired TTL) are kept for
    # inspection instead of being dropped.
    await channel.declare_queue(f"{ASSISTANT_QUEUE}.dlq", durable=True)
    return await channel.declare_queue(
        ASSISTANT_QUEUE, durable=True, arguments=nest_queue_arguments(ASSISTANT_QUEUE)
    )


def make_publisher(channel: AbstractChannel) -> Publish:
    async def publish(body: bytes) -> None:
        await channel.default_exchange.publish(
            aio_pika.Message(
                body,
                content_type="application/json",
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            ),
            routing_key=MESSAGE_WORKER_QUEUE,
            mandatory=True,
        )

    return publish


async def process(message: AbstractIncomingMessage, handler: QuestionHandler) -> None:
    # Ack on success. On error, requeue once; a redelivered message that fails
    # again is dead-lettered.
    async with message.process(requeue=True, reject_on_redelivered=True, ignore_processed=True):
        try:
            question = parse_question(message.body)
        except InvalidMessageError as error:
            logger.error("dead-lettering delivery %s: %s", message.delivery_tag, error)
            await message.reject(requeue=False)
            return
        await handler.handle(question)


class Consumer:
    """Processes deliveries one by one and lets shutdown wait for the current one."""

    def __init__(self, handler: QuestionHandler):
        self._handler = handler
        self._busy = asyncio.Lock()

    async def __call__(self, message: AbstractIncomingMessage) -> None:
        async with self._busy:
            try:
                await process(message, self._handler)
            except Exception:
                action = "dead-lettered" if message.redelivered else "requeued"
                logger.exception("delivery %s failed and was %s", message.delivery_tag, action)

    async def drain(self, timeout: float) -> None:
        try:
            await asyncio.wait_for(self._busy.acquire(), timeout)
        except TimeoutError:
            logger.warning("shutting down with an answer in progress; it will be redelivered")
        else:
            self._busy.release()


async def run(settings: Settings, stop: asyncio.Event) -> None:
    embedder = GeminiEmbedder(
        settings.embedding_model, settings.embedding_dimensions, settings.google_api_key
    )
    store = KnowledgeStore.connect(settings.database_url, settings.embedding_dimensions)
    interactions_conn = psycopg.connect(settings.database_url, autocommit=True)
    connection = None
    try:
        interactions = InteractionStore(interactions_conn)
        interactions.ensure_schema()
        graph = build_graph(
            retrieve=lambda q: store.search(embedder.embed_query(q), settings.retrieval_top_k),
            generator=GeminiAnswerGenerator(settings.chat_model, settings.google_api_key),
            score_threshold=settings.handoff_score_threshold,
        )

        connection = await aio_pika.connect_robust(settings.rabbitmq_url)
        channel = await connection.channel(on_return_raises=True)
        await channel.set_qos(prefetch_count=PREFETCH)
        queue = await declare_topology(channel)

        consumer = Consumer(
            QuestionHandler(
                answer=lambda question: graph.invoke({"question": question}),
                interactions=interactions,
                publish=make_publisher(channel),
            )
        )
        consumer_tag = await queue.consume(consumer)
        logger.info("waiting for questions on %s", ASSISTANT_QUEUE)

        await stop.wait()
        logger.info("stopping: no new questions, finishing the current one")
        await queue.cancel(consumer_tag)
        await consumer.drain(SHUTDOWN_GRACE_SECONDS)
    finally:
        if connection is not None:
            await connection.close()
        interactions_conn.close()
        store.close()


async def _main() -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        with contextlib.suppress(NotImplementedError):  # Windows
            loop.add_signal_handler(sig, stop.set)
    await run(Settings(), stop)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    asyncio.run(_main())


if __name__ == "__main__":
    main()
