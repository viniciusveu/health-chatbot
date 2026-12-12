import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  ROOT_CONTEXT,
  SpanStatusCode,
  context,
  propagation,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import type { MessageToSend } from '@app/database';
import {
  AppointmentStatus,
  ContextOptions,
  LogStatus,
} from '@app/shared/enums';
import { SEND_GATE, SendGate } from './send-gate';

const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
const error = jest
  .spyOn(Logger.prototype, 'error')
  .mockImplementation(() => {});

const received = new Date('2026-12-10T12:00:00Z');

/** A queued message whose turn has come: by default, an event's request */
function due(change: Partial<MessageToSend> = {}): MessageToSend {
  return {
    eventId: 10,
    contact: '+5511999999999',
    body: 'Olá! Confirma sua consulta?',
    traceContext: null,
    waitedMs: 0,
    fromEvent: true,
    status: LogStatus.EVENT_PROCESSED,
    contextType: ContextOptions.CONFIRM_APPOINTMENT,
    appointmentId: 7,
    receivedAt: received,
    ...change,
  };
}

describe('SendGate', () => {
  const outgoing = {
    enqueue: jest.fn(),
    nextToSend: jest.fn(),
    remove: jest.fn(),
  };
  const appointments = {
    getAppointmentById: jest.fn(),
    changeStatusById: jest.fn(),
  };
  const feedback = {
    create: jest.fn(),
    hasAppointmentFeedback: jest.fn(),
  };
  const loggingService = {
    claimSend: jest.fn(),
    holdClaim: jest.fn((_id: number, _token: string, run: () => unknown) =>
      run(),
    ),
    eventSkipped: jest.fn(),
  };
  const messageWorkerService = { sendMessage: jest.fn() };

  function buildGate(env: Record<string, string> = {}): SendGate {
    const config = { get: (key: string) => env[key] };
    return new SendGate(
      outgoing,
      appointments,
      feedback,
      loggingService as never,
      messageWorkerService as never,
      config as unknown as ConfigService,
    );
  }

  /** Runs one pass and waits for the sends it started */
  async function pass(gate: SendGate): Promise<void> {
    await gate.runPass();
    await gate.onModuleDestroy();
  }

  beforeEach(() => {
    jest.clearAllMocks();
    outgoing.enqueue.mockResolvedValue('queued');
    outgoing.nextToSend.mockResolvedValue([]);
    outgoing.remove.mockResolvedValue(undefined);
    loggingService.claimSend.mockResolvedValue({
      outcome: 'claimed',
      token: 'token-a',
    });
    appointments.getAppointmentById.mockResolvedValue({
      id: 7,
      status: AppointmentStatus.PENDING,
      date_time: new Date(Date.now() + 24 * 60 * 60 * 1000),
      status_changed_at: null,
    });
    feedback.hasAppointmentFeedback.mockResolvedValue(false);
    messageWorkerService.sendMessage.mockResolvedValue(undefined);
  });

  describe('policy', () => {
    it('waits 30 s at most, and not for deliveries nobody reports', () => {
      expect(buildGate().policy).toEqual({
        maxWaitMs: 30_000,
        lookbackMs: SEND_GATE.lookbackMs,
        waitForDelivery: false,
      });
    });

    it('waits for the delivery status when Twilio reports it, as long as configured', () => {
      const gate = buildGate({
        TWILIO_STATUS_CALLBACK_URL: 'https://chatbot.example.com/status',
        SEND_ORDER_MAX_WAIT_MS: '10000',
      });

      expect(gate.policy).toMatchObject({
        maxWaitMs: 10_000,
        waitForDelivery: true,
      });
    });
  });

  describe('enqueue', () => {
    it('queues the message with the current trace and starts a pass', async () => {
      const gate = buildGate();
      const nudge = jest.spyOn(gate, 'nudge');

      await expect(
        gate.enqueue({ eventId: 10, contact: '+5511999999999', message: 'Oi' }),
      ).resolves.toBe('queued');

      expect(outgoing.enqueue).toHaveBeenCalledWith({
        eventId: 10,
        contact: '+5511999999999',
        body: 'Oi',
        traceContext: undefined,
      });
      expect(nudge).toHaveBeenCalledTimes(1);
    });

    it('does not start a pass for a copy', async () => {
      outgoing.enqueue.mockResolvedValue('duplicate');
      const gate = buildGate();
      const nudge = jest.spyOn(gate, 'nudge');

      await gate.enqueue({ eventId: 10, contact: '+55119', message: 'Oi' });

      expect(nudge).not.toHaveBeenCalled();
    });
  });

  describe('a pass', () => {
    it('sends each message whose turn came under its claim, then takes it off the queue', async () => {
      outgoing.nextToSend.mockResolvedValue([due()]);
      const gate = buildGate();
      const nudge = jest.spyOn(gate, 'nudge');

      await pass(gate);

      expect(outgoing.nextToSend).toHaveBeenCalledWith(
        SEND_GATE.maxConcurrent,
        gate.policy,
        [],
      );
      expect(loggingService.claimSend).toHaveBeenCalledWith(10);
      expect(loggingService.holdClaim).toHaveBeenCalledWith(
        10,
        'token-a',
        expect.any(Function),
      );
      expect(messageWorkerService.sendMessage).toHaveBeenCalledWith({
        eventId: 10,
        contact: '+5511999999999',
        message: 'Olá! Confirma sua consulta?',
      });
      expect(outgoing.remove).toHaveBeenCalledWith(10);
      // The patient's next message may be due now.
      expect(nudge).toHaveBeenCalled();
    });

    it('leaves out the messages it is still sending, and asks only for free slots', async () => {
      let finish: () => void = () => {};
      messageWorkerService.sendMessage.mockReturnValueOnce(
        new Promise<void>((resolve) => (finish = resolve)),
      );
      outgoing.nextToSend.mockResolvedValueOnce([due()]);
      const gate = buildGate();

      await gate.runPass();
      await new Promise((resolve) => setImmediate(resolve));
      await gate.runPass();
      finish();
      await gate.onModuleDestroy();

      expect(outgoing.nextToSend).toHaveBeenLastCalledWith(
        SEND_GATE.maxConcurrent - 1,
        gate.policy,
        [10],
      );
      expect(messageWorkerService.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('sends different patients at the same time', async () => {
      const finishers: (() => void)[] = [];
      messageWorkerService.sendMessage.mockImplementation(
        () => new Promise<void>((resolve) => finishers.push(resolve)),
      );
      outgoing.nextToSend.mockResolvedValue([
        due({ eventId: 10, contact: '+5511111111111' }),
        due({ eventId: 11, contact: '+5522222222222' }),
      ]);
      const gate = buildGate();

      await gate.runPass();
      await new Promise((resolve) => setImmediate(resolve));

      expect(messageWorkerService.sendMessage).toHaveBeenCalledTimes(2);
      finishers.forEach((finish) => finish());
      await gate.onModuleDestroy();
    });

    it('leaves a message another worker holds, without a new pass at once', async () => {
      loggingService.claimSend.mockResolvedValue({ outcome: 'held' });
      outgoing.nextToSend.mockResolvedValue([due()]);
      const gate = buildGate();
      const nudge = jest.spyOn(gate, 'nudge');

      await pass(gate);

      expect(messageWorkerService.sendMessage).not.toHaveBeenCalled();
      expect(outgoing.remove).not.toHaveBeenCalled();
      expect(nudge).not.toHaveBeenCalled();
    });

    it('takes off, without sending it, a message whose row was already sent', async () => {
      loggingService.claimSend.mockResolvedValue({ outcome: 'done' });
      outgoing.nextToSend.mockResolvedValue([
        due({ status: LogStatus.MESSAGE_SENT }),
      ]);

      await pass(buildGate());

      expect(messageWorkerService.sendMessage).not.toHaveBeenCalled();
      expect(outgoing.remove).toHaveBeenCalledWith(10);
    });

    it("skips an event's message that no longer applies, under the claim", async () => {
      appointments.getAppointmentById.mockResolvedValue({
        id: 7,
        status: AppointmentStatus.CONFIRMED,
        date_time: new Date(Date.now() + 24 * 60 * 60 * 1000),
        // The patient answered an earlier request after this event came in.
        status_changed_at: new Date(received.getTime() + 60_000),
      });
      outgoing.nextToSend.mockResolvedValue([due()]);

      await pass(buildGate());

      expect(appointments.getAppointmentById).toHaveBeenCalledWith('7');
      expect(loggingService.eventSkipped).toHaveBeenCalledWith(10);
      expect(messageWorkerService.sendMessage).not.toHaveBeenCalled();
      expect(outgoing.remove).toHaveBeenCalledWith(10);
      expect(log).toHaveBeenCalledWith(
        'Event 10 not sent: appointment 7 was CONFIRMED after the event',
      );
    });

    it('skips a request for a rating the patient already gave', async () => {
      feedback.hasAppointmentFeedback.mockResolvedValue(true);
      outgoing.nextToSend.mockResolvedValue([
        due({ contextType: ContextOptions.COLLECT_FEEDBACK }),
      ]);

      await pass(buildGate());

      expect(feedback.hasAppointmentFeedback).toHaveBeenCalledWith(7);
      expect(loggingService.eventSkipped).toHaveBeenCalledWith(10);
      expect(messageWorkerService.sendMessage).not.toHaveBeenCalled();
    });

    it('always sends a reply to the patient, which no event caused', async () => {
      // "Sua consulta foi confirmada": the reply's row carries the context
      // of the question, and the appointment was just confirmed.
      appointments.getAppointmentById.mockResolvedValue({
        id: 7,
        status: AppointmentStatus.CONFIRMED,
        date_time: new Date(Date.now() + 24 * 60 * 60 * 1000),
        status_changed_at: new Date(received.getTime() + 1_000),
      });
      outgoing.nextToSend.mockResolvedValue([
        due({ fromEvent: false, status: LogStatus.MESSAGE_PROCESSED }),
      ]);

      await pass(buildGate());

      expect(appointments.getAppointmentById).not.toHaveBeenCalled();
      expect(messageWorkerService.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('keeps a message whose send threw queued, to claim it again after the lease', async () => {
      messageWorkerService.sendMessage.mockRejectedValue(
        new Error('database down'),
      );
      outgoing.nextToSend.mockResolvedValue([due()]);
      const gate = buildGate();
      const nudge = jest.spyOn(gate, 'nudge');

      await pass(gate);

      expect(outgoing.remove).not.toHaveBeenCalled();
      expect(nudge).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(
          'Event 10: send not completed, it stays queued',
        ),
        expect.anything(),
      );
    });

    it('logs a pass that failed and carries on', async () => {
      outgoing.nextToSend.mockRejectedValue(new Error('database down'));

      await expect(pass(buildGate())).resolves.toBeUndefined();

      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Send gate pass failed'),
        expect.anything(),
      );
    });

    it('logs how long a message waited for the earlier ones', async () => {
      outgoing.nextToSend.mockResolvedValue([due({ waitedMs: 7_073 })]);

      await pass(buildGate());

      expect(log).toHaveBeenCalledWith(
        "Event 10 waited 7073 ms for the patient's earlier messages",
      );
    });

    it("checks an event's message again when a send taken over finds the row mid-send", async () => {
      // The worker that claimed it died, maybe before its check finished.
      appointments.getAppointmentById.mockResolvedValue({
        id: 7,
        status: AppointmentStatus.CANCELLED,
        date_time: new Date(Date.now() + 24 * 60 * 60 * 1000),
        status_changed_at: new Date(received.getTime() + 60_000),
      });
      outgoing.nextToSend.mockResolvedValue([
        due({ status: LogStatus.MESSAGE_SENDING }),
      ]);

      await pass(buildGate());

      expect(loggingService.eventSkipped).toHaveBeenCalledWith(10);
      expect(messageWorkerService.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('tracing', () => {
    const exporter = new InMemorySpanExporter();
    // The trace of the consumer that queued the message
    const queuedIn = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
    };
    const traceparent = `00-${queuedIn.traceId}-${queuedIn.spanId}-01`;

    beforeAll(() => {
      context.setGlobalContextManager(new AsyncLocalStorageContextManager());
      propagation.setGlobalPropagator(new W3CTraceContextPropagator());
      trace.setGlobalTracerProvider(
        new TracerProvider({
          spanProcessors: [new SimpleSpanProcessor({ exporter })],
        }),
      );
    });
    afterAll(() => {
      trace.disable();
      propagation.disable();
      context.disable();
    });
    beforeEach(() => exporter.reset());

    it('queues a message with the trace it was handled in', async () => {
      const span = trace.getTracer('test').startSpan('process');
      await context.with(trace.setSpan(ROOT_CONTEXT, span), () =>
        buildGate().enqueue({ eventId: 10, contact: '+55119', message: 'Oi' }),
      );
      span.end();

      expect(outgoing.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          traceContext: {
            traceparent: `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`,
          },
        }),
      );
    });

    it('sends in a span that continues that trace, with the time it waited', async () => {
      let activeDuringSend: string | undefined;
      messageWorkerService.sendMessage.mockImplementation(async () => {
        activeDuringSend = trace.getActiveSpan()?.spanContext().spanId;
      });
      outgoing.nextToSend.mockResolvedValue([
        due({
          traceContext: { traceparent },
          waitedMs: 2_000,
        }),
      ]);

      await pass(buildGate());

      const [span] = exporter.getFinishedSpans();
      expect(span.name).toBe('send whatsapp');
      expect(span.spanContext().traceId).toBe(queuedIn.traceId);
      expect(span.parentSpanContext?.spanId).toBe(queuedIn.spanId);
      expect(span.attributes['chatbot.event.id']).toBe(10);
      expect(span.attributes['chatbot.send.waited_ms']).toBe(2_000);
      // The Twilio call and the SQL are children of it.
      expect(activeDuringSend).toBe(span.spanContext().spanId);
    });

    it('marks the span of a send that failed', async () => {
      messageWorkerService.sendMessage.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED'), {
          code: 'ECONNREFUSED',
        }),
      );
      outgoing.nextToSend.mockResolvedValue([due()]);

      await pass(buildGate());

      const [span] = exporter.getFinishedSpans();
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('Error ECONNREFUSED');
    });
  });
});
