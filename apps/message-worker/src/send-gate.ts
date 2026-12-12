import { AsyncLocalStorage } from 'node:async_hooks';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SpanKind, context, trace } from '@opentelemetry/api';
import type {
  AppointmentRepositoryInterface,
  EnqueueOutcome,
  FeedbackRepositoryInterface,
  MessageToSend,
  OutgoingMessageRepositoryInterface,
  SendOrderPolicy,
} from '@app/database';
import { LoggingService } from '@app/logging';
import { ContextOptions, LogStatus } from '@app/shared/enums';
import {
  describeError,
  parseNonNegativeNumber,
  stackFrames,
  staleReason,
} from '@app/shared/helpers';
import { recordFailure, tracer } from '@app/telemetry/messaging';
import { contextFromHeaders, traceHeadersOf } from '@app/telemetry/propagation';
import { MessageWorkerService } from './message-worker.service';

export const SEND_GATE = {
  /** The most messages (to different patients) sent at the same time */
  maxConcurrent: 20,
  /** Pause between passes when nothing nudged the gate */
  pollIntervalMs: 1_000,
  /**
   * How far back a patient's unfinished rows still hold a message. A row
   * can stay unfinished for good (a question the assistant parked for an
   * operator), and must not slow every later message of the patient.
   */
  lookbackMs: 5 * 60 * 1000,
  /** SEND_ORDER_MAX_WAIT_MS when unset */
  defaultMaxWaitMs: 30_000,
};

/**
 * Sends a patient's WhatsApp messages one at a time, in the order of the
 * events and messages that caused them.
 *
 * The order can change on the way here: chatbot-core handles several
 * events at once and an LLM call takes seconds, the Python assistant
 * publishes its answers straight to this worker's queue, and a failed
 * publish is retried while later ones pass it. WhatsApp itself does not
 * deliver two messages sent close together in order. So the order is
 * restored at the last step: the worker queues each message in
 * OutgoingMessage and acks it, and this gate sends, per patient, the oldest
 * one queued, once
 *
 * - no earlier event or message of the patient may still lead to a
 *   WhatsApp (chatbot-core is still writing it, say), and
 * - the previous message sent to the patient was delivered (or failed),
 *   as Twilio's status callbacks report it,
 *
 * or once it has waited SEND_ORDER_MAX_WAIT_MS (30 s by default): a phone
 * that is off confirms nothing until it is back, and only that patient
 * waits. Different patients never wait for each other.
 *
 * Without TWILIO_STATUS_CALLBACK_URL nothing reports deliveries, so the
 * gate only keeps the order in which messages are handed to Twilio.
 *
 * Several workers can run the gate: each send is claimed on its MessageLog
 * row (claimSend), so a message goes out once, and a later one is never a
 * candidate while an earlier one of the patient is queued.
 */
@Injectable()
export class SendGate implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SendGate.name);
  readonly policy: SendOrderPolicy;
  /** The sends in progress, by event id */
  private readonly sending = new Map<number, Promise<void>>();
  private timer?: NodeJS.Timeout;
  private pass?: Promise<void>;
  private running = false;
  private nudged = false;
  /** Runs a function in the async context of startup (see OutboxRelay) */
  private readonly inGateContext = AsyncLocalStorage.snapshot();

  constructor(
    @Inject('OutgoingMessageRepository')
    private readonly outgoing: OutgoingMessageRepositoryInterface,
    @Inject('AppointmentRepository')
    private readonly appointments: AppointmentRepositoryInterface,
    @Inject('FeedbackRepository')
    private readonly feedback: FeedbackRepositoryInterface,
    private readonly loggingService: LoggingService,
    private readonly messageWorkerService: MessageWorkerService,
    configService: ConfigService,
  ) {
    this.policy = {
      maxWaitMs: parseNonNegativeNumber(
        configService.get('SEND_ORDER_MAX_WAIT_MS'),
        SEND_GATE.defaultMaxWaitMs,
      ),
      lookbackMs: SEND_GATE.lookbackMs,
      waitForDelivery: !!configService.get<string>(
        'TWILIO_STATUS_CALLBACK_URL',
      ),
    };
  }

  onApplicationBootstrap(): void {
    this.running = true;
    this.schedule(0);
  }

  /** Lets the sends in progress finish before the database closes. */
  async onModuleDestroy(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    await this.pass;
    await Promise.allSettled(this.sending.values());
  }

  /**
   * Queues a message for its turn. Keeps the current trace (the RabbitMQ
   * message being handled), which the send continues.
   */
  async enqueue(data: {
    eventId: number;
    contact: string;
    message: string;
  }): Promise<EnqueueOutcome> {
    const outcome = await this.outgoing.enqueue({
      eventId: data.eventId,
      contact: data.contact,
      body: data.message,
      traceContext: traceHeadersOf(),
    });
    if (outcome === 'queued') {
      this.nudge();
    }
    return outcome;
  }

  /**
   * Runs a pass now instead of at the next poll: a message was queued, a
   * delivery reported, or a send finished.
   */
  nudge(): void {
    if (!this.running) {
      return;
    }
    if (this.pass) {
      this.nudged = true;
    } else {
      this.schedule(0);
    }
  }

  /** Starts the sends whose turn has come, without waiting for them. */
  async runPass(): Promise<void> {
    try {
      const free = SEND_GATE.maxConcurrent - this.sending.size;
      if (free <= 0) {
        return;
      }
      const due = await this.outgoing.nextToSend(free, this.policy, [
        ...this.sending.keys(),
      ]);
      for (const message of due) {
        const send = this.send(message).then((settled) => {
          this.sending.delete(message.eventId);
          // The patient's next message may be due now. Not after a message
          // held elsewhere or a failure: the next pass would only find it
          // again at once.
          if (settled) {
            this.nudge();
          }
        });
        this.sending.set(message.eventId, send);
      }
    } catch (error) {
      this.logger.error(
        `Send gate pass failed (${describeError(error)})`,
        stackFrames(error),
      );
    }
  }

  /**
   * Sends one message in a span that continues the trace it was queued in,
   * and tells whether it left the queue. A failure leaves it queued: a send
   * that threw was not made (see MessageWorkerService.sendMessage), and it
   * is claimed again once the lease runs out.
   */
  private async send(message: MessageToSend): Promise<boolean> {
    const waitedMs = Date.now() - new Date(message.createdAt).getTime();
    const parent = contextFromHeaders(message.traceContext);
    const span = tracer().startSpan(
      'send whatsapp',
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          'chatbot.event.id': message.eventId,
          'chatbot.send.waited_ms': waitedMs,
        },
      },
      parent,
    );
    try {
      return await context.with(trace.setSpan(parent, span), () =>
        this.claimAndSend(message, waitedMs),
      );
    } catch (error) {
      recordFailure(span, error);
      this.logger.error(
        `Event ${message.eventId}: send not completed, it stays queued (${describeError(error)})`,
        stackFrames(error),
      );
      return false;
    } finally {
      span.end();
    }
  }

  private async claimAndSend(
    message: MessageToSend,
    waitedMs: number,
  ): Promise<boolean> {
    const { eventId } = message;
    const claim = await this.loggingService.claimSend(eventId);
    switch (claim.outcome) {
      case 'held':
        // Another worker is sending it, or died doing so: its lease runs out.
        return false;
      case 'done':
        this.logger.warn(`Event ${eventId} was already sent, taken off`);
        await this.outgoing.remove(eventId);
        return true;
      case 'missing':
        await this.outgoing.remove(eventId);
        return true;
    }

    if (waitedMs >= this.policy.maxWaitMs) {
      this.logger.warn(
        `Event ${eventId} waited the ${this.policy.maxWaitMs} ms limit for the patient's earlier messages; sent without them`,
      );
    } else if (waitedMs >= 1_000) {
      this.logger.log(
        `Event ${eventId} waited ${waitedMs} ms for the patient's earlier messages`,
      );
    }

    await this.loggingService.holdClaim(eventId, claim.token, async () => {
      const stale = await this.staleReason(message);
      if (stale) {
        this.logger.log(`Event ${eventId} not sent: ${stale}`);
        await this.loggingService.eventSkipped(eventId);
        return;
      }
      await this.messageWorkerService.sendMessage({
        eventId,
        contact: message.contact,
        message: message.body,
      });
    });
    await this.outgoing.remove(eventId);
    return true;
  }

  /**
   * Whether an event's message no longer applies, checked again right before
   * it goes: it may have waited, or come back from the dead-letter queue
   * hours late. Only for messages that events caused; a reply to the
   * patient always goes. The row's status was read before the claim, so
   * a send taken over from a worker that died is not checked again: that
   * worker checked it moments before.
   */
  private async staleReason(
    message: MessageToSend,
  ): Promise<string | undefined> {
    if (
      message.status !== LogStatus.EVENT_PROCESSED ||
      !message.contextType ||
      message.appointmentId == null
    ) {
      return undefined;
    }
    const appointment = await this.appointments.getAppointmentById(
      `${message.appointmentId}`,
    );
    if (!appointment) {
      return undefined;
    }
    const event = message.contextType as ContextOptions;
    return staleReason(event, appointment, {
      now: new Date(),
      receivedAt: message.receivedAt,
      hasFeedback:
        event === ContextOptions.COLLECT_FEEDBACK &&
        (await this.feedback.hasAppointmentFeedback(message.appointmentId)),
    });
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    const pass = () => {
      this.pass = this.runPass().finally(() => {
        this.pass = undefined;
        if (this.running) {
          this.schedule(this.nudged ? 0 : SEND_GATE.pollIntervalMs);
          this.nudged = false;
        }
      });
    };
    // Each pass sets the next one, so it must not run in the context of
    // whoever nudged it (a request's trace, a held claim). See OutboxRelay.
    this.timer = setTimeout(() => this.inGateContext(pass), delayMs);
  }
}
