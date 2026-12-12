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
- a question that waits in the queue past the 120 s TTL is dead-lettered too;
- the worker also consumes the dead letters and answers each one with a human
  handoff (or the emergency message), so the patient always gets a reply;
- a dead letter that cannot be handed off either is parked in
  `assistant_queue.parked` for an operator;
- an unroutable reply (no message worker queue) raises instead of vanishing.
"""

import asyncio
import contextlib
import logging
import signal
from collections.abc import Awaitable, Callable
from datetime import timedelta

import aio_pika
from aio_pika.abc import AbstractChannel, AbstractIncomingMessage, AbstractQueue

from assistant.agent.generator import make_answer_generator
from assistant.agent.graph import HandoffReason, build_graph
from assistant.agent.rewriter import make_question_rewriter
from assistant.config import Settings
from assistant.db import open_pool
from assistant.knowledge.embeddings import make_embedder
from assistant.knowledge.ingest import warn_if_index_stale
from assistant.knowledge.store import KnowledgeStore
from assistant.worker.contract import (
    ASSISTANT_QUEUE,
    MESSAGE_WORKER_QUEUE,
    InvalidMessageError,
    nest_queue_arguments,
    parse_question,
)
from assistant.worker.handler import HistoryPolicy, Publish, QuestionHandler
from assistant.worker.interactions import InteractionStore

logger = logging.getLogger("assistant.worker")

PREFETCH = 1
"""One question at a time per worker. Scale out by running more replicas:
RabbitMQ spreads the queue across competing consumers."""

SHUTDOWN_GRACE_SECONDS = 8.0
"""Time to finish the answer in progress on SIGTERM (Docker waits 10 s)."""


DEAD_LETTER_QUEUE = f"{ASSISTANT_QUEUE}.dlq"
PARKED_QUEUE = f"{ASSISTANT_QUEUE}.parked"


async def declare_topology(channel: AbstractChannel) -> tuple[AbstractQueue, AbstractQueue]:
    """Returns the question queue and its dead-letter queue.

    assistant_queue -> assistant_queue.dlq -> assistant_queue.parked
    (Nest's arguments)  (handed off here)     (no consumer: kept for an operator)
    """
    await channel.declare_queue(PARKED_QUEUE, durable=True)
    dead_letters = await channel.declare_queue(
        DEAD_LETTER_QUEUE,
        durable=True,
        arguments={"x-dead-letter-exchange": "", "x-dead-letter-routing-key": PARKED_QUEUE},
    )
    questions = await channel.declare_queue(
        ASSISTANT_QUEUE, durable=True, arguments=nest_queue_arguments(ASSISTANT_QUEUE)
    )
    return questions, dead_letters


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


async def process_question(message: AbstractIncomingMessage, handler: QuestionHandler) -> None:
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


async def process_dead_letter(message: AbstractIncomingMessage, handler: QuestionHandler) -> None:
    # Same retry policy as the question queue; the next stop is the parked queue.
    async with message.process(requeue=True, reject_on_redelivered=True, ignore_processed=True):
        try:
            question = parse_question(message.body)
        except InvalidMessageError as error:
            logger.error("parking dead letter %s: %s", message.delivery_tag, error)
            await message.reject(requeue=False)
            return
        await handler.handle_unanswered(question, death_reason(message))


def death_reason(message: AbstractIncomingMessage) -> HandoffReason:
    """Why the broker dead-lettered the question. `expired` means it waited past
    the TTL (worker down or overloaded); anything else means it failed."""
    headers = message.headers or {}
    reason = headers.get("x-last-death-reason")  # RabbitMQ 3.13+
    if reason is None:
        deaths = headers.get("x-death") or []
        reason = deaths[0].get("reason") if deaths else None
    if isinstance(reason, bytes):
        reason = reason.decode()
    if reason == "expired":
        return HandoffReason.ASSISTANT_UNAVAILABLE
    return HandoffReason.ASSISTANT_ERROR


Process = Callable[[AbstractIncomingMessage, QuestionHandler], Awaitable[None]]


class Consumer:
    """Processes deliveries one by one and lets shutdown wait for the current one."""

    def __init__(self, process: Process, handler: QuestionHandler):
        self._process = process
        self._handler = handler
        self._busy = asyncio.Lock()

    async def __call__(self, message: AbstractIncomingMessage) -> None:
        async with self._busy:
            try:
                await self._process(message, self._handler)
            except Exception:
                action = "rejected" if message.redelivered else "requeued"
                logger.exception(
                    "delivery %s from %s failed and was %s",
                    message.delivery_tag,
                    message.routing_key,
                    action,
                )

    async def drain(self, timeout: float) -> None:
        try:
            await asyncio.wait_for(self._busy.acquire(), timeout)
        except TimeoutError:
            logger.warning("shutting down with a delivery in progress; it will be redelivered")
        else:
            self._busy.release()


async def run(settings: Settings, stop: asyncio.Event) -> None:
    embedder = make_embedder(settings)
    # One pool for both stores: the question consumer and the dead-letter
    # consumer may each hold a connection at the same time.
    pool = open_pool(settings.database_url, max_size=2)
    connection = None
    try:
        store = KnowledgeStore(pool, settings.embedding_dimensions)
        interactions = InteractionStore(pool)
        interactions.ensure_schema()
        logger.info(
            "answers: %s %s; embeddings: %s %s (%d dims); handoff below %.2f similarity; "
            "follow-ups read the last %d turns within %d min",
            settings.chat_provider,
            settings.resolved_chat_model,
            settings.embedding_provider,
            embedder.model_name,
            embedder.dimensions,
            settings.handoff_score_threshold,
            settings.history_turns,
            settings.history_window_minutes,
        )
        warn_if_index_stale(settings.knowledge_base_dir, store, embedder)
        graph = build_graph(
            retrieve=lambda q: store.search(embedder.embed_query(q), settings.retrieval_top_k),
            generator=make_answer_generator(settings),
            score_threshold=settings.handoff_score_threshold,
            rewriter=make_question_rewriter(settings) if settings.history_turns else None,
        )

        connection = await aio_pika.connect_robust(settings.rabbitmq_url)
        channel = await connection.channel(on_return_raises=True)
        await channel.set_qos(prefetch_count=PREFETCH)
        questions, dead_letters = await declare_topology(channel)

        handler = QuestionHandler(
            answer=lambda question, history: graph.invoke(
                {"question": question, "history": list(history)}
            ),
            interactions=interactions,
            publish=make_publisher(channel),
            history=HistoryPolicy(
                turns=settings.history_turns,
                window=timedelta(minutes=settings.history_window_minutes),
            ),
        )
        consumers = {
            questions: Consumer(process_question, handler),
            dead_letters: Consumer(process_dead_letter, handler),
        }
        tags = {queue: await queue.consume(consumer) for queue, consumer in consumers.items()}
        logger.info("waiting for questions on %s", ASSISTANT_QUEUE)

        await stop.wait()
        logger.info("stopping: no new deliveries, finishing the current ones")
        for queue, tag in tags.items():
            await queue.cancel(tag)
        await asyncio.gather(
            *(consumer.drain(SHUTDOWN_GRACE_SECONDS) for consumer in consumers.values())
        )
    finally:
        if connection is not None:
            await connection.close()
        # Safe even if an answer is still running in its thread: the pool
        # closes a borrowed connection only when it is given back.
        pool.close()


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
