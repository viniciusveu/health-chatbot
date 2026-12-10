import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { NEVER, of, throwError } from 'rxjs';
import type {
  OutboxRepositoryInterface,
  PendingOutboxMessage,
} from '@app/database';
import { OUTBOX_RELAY, OutboxRelay, outboxRetryDelayMs } from './outbox-relay';

const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
const error = jest
  .spyOn(Logger.prototype, 'error')
  .mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

const message = (
  id: number,
  queue = 'chatbot_queue',
): PendingOutboxMessage => ({
  id,
  queue,
  pattern: 'appointment-created',
  payload: { eventId: id, contact: '5511999990000' },
  attempts: 0,
});

/**
 * An outbox that hands out `batches` one per relayBatch call and, like the
 * real one, stops a batch at the first failed publish.
 */
function buildOutbox(batches: PendingOutboxMessage[][]) {
  const outbox = {
    relayBatch: jest.fn(async (_limit, publish, retryDelayMs) => {
      const due = batches.shift() ?? [];
      let published = 0;
      for (const m of due) {
        try {
          await publish(m);
        } catch (failure) {
          const retryAt = new Date(Date.now() + retryDelayMs(m.attempts + 1));
          return { published, failed: { message: m, error: failure, retryAt } };
        }
        published++;
      }
      return { published };
    }),
    deletePublishedBefore: jest.fn().mockResolvedValue(0),
  };
  return outbox as typeof outbox & OutboxRepositoryInterface;
}

function buildClient(emit = jest.fn().mockReturnValue(of(undefined))) {
  return { emit, close: jest.fn().mockResolvedValue(undefined) };
}

function buildRelay(
  outbox: OutboxRepositoryInterface,
  clients: ReturnType<typeof buildClient>[],
) {
  const createClient = jest.fn(() => clients.shift() as unknown as ClientProxy);
  return { relay: new OutboxRelay(outbox, createClient), createClient };
}

describe('OutboxRelay', () => {
  const dbType = process.env.DB_TYPE;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DB_TYPE = 'prisma';
  });

  afterEach(() => {
    process.env.DB_TYPE = dbType;
    jest.useRealTimers();
  });

  it('backs off exponentially up to five minutes', () => {
    expect([1, 2, 3, 10, 30].map(outboxRetryDelayMs)).toEqual([
      1_000, 2_000, 4_000, 300_000, 300_000,
    ]);
  });

  describe('runPass', () => {
    it('publishes each message with its pattern, one client per queue', async () => {
      const outbox = buildOutbox([
        [message(1), message(2, 'integrations_queue'), message(3)],
      ]);
      const chatbot = buildClient();
      const integrations = buildClient();
      const { relay, createClient } = buildRelay(outbox, [
        chatbot,
        integrations,
      ]);

      await relay.runPass();

      expect(createClient.mock.calls).toEqual([
        ['chatbot_queue'],
        ['integrations_queue'],
      ]);
      expect(chatbot.emit).toHaveBeenCalledTimes(2);
      expect(chatbot.emit).toHaveBeenCalledWith(
        'appointment-created',
        message(1).payload,
      );
      expect(integrations.emit).toHaveBeenCalledTimes(1);
    });

    it('keeps going while batches come back full', async () => {
      const full = Array.from({ length: OUTBOX_RELAY.batchSize }, (_, i) =>
        message(i + 1),
      );
      const outbox = buildOutbox([full, [message(99)]]);
      const { relay } = buildRelay(outbox, [buildClient()]);

      await relay.runPass();

      expect(outbox.relayBatch).toHaveBeenCalledTimes(2);
    });

    it('stops at a failed publish, logs it without the payload and drops the client', async () => {
      const outbox = buildOutbox([[message(1), message(2)], [message(2)]]);
      const failing = buildClient(
        jest.fn().mockReturnValue(throwError(() => new Error('nack'))),
      );
      const fresh = buildClient();
      const { relay, createClient } = buildRelay(outbox, [failing, fresh]);

      await relay.runPass();

      expect(outbox.relayBatch).toHaveBeenCalledTimes(1);
      expect(failing.close).toHaveBeenCalled();
      const logged = warn.mock.calls.flat().join('\n');
      expect(logged).toContain(
        'Outbox message 1 ("appointment-created" to chatbot_queue) not published, attempt 1',
      );
      expect(logged).not.toContain('5511999990000');

      // The retry gets a new client.
      await relay.runPass();
      expect(createClient).toHaveBeenCalledTimes(2);
      expect(fresh.emit).toHaveBeenCalledTimes(1);
    });

    it('gives up on a publish the broker never confirms', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([[message(1)]]);
      const stuck = buildClient(jest.fn().mockReturnValue(NEVER));
      const { relay } = buildRelay(outbox, [stuck]);

      const pass = relay.runPass();
      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.publishTimeoutMs);
      await pass;

      expect(warn.mock.calls.flat().join('\n')).toContain('TimeoutError');
      expect(stuck.close).toHaveBeenCalled();
    });

    it('logs a pass that fails, for example with the database down', async () => {
      const outbox = buildOutbox([]);
      outbox.relayBatch.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const { relay } = buildRelay(outbox, []);

      await expect(relay.runPass()).resolves.toBeUndefined();

      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Outbox pass failed (Error)'),
        expect.any(String),
      );
    });

    it('deletes old published messages at most once an hour', async () => {
      jest.useFakeTimers({ now: new Date('2026-12-10T12:00:00Z') });
      const outbox = buildOutbox([]);
      const { relay } = buildRelay(outbox, []);

      await relay.runPass();
      await relay.runPass();
      expect(outbox.deletePublishedBefore).toHaveBeenCalledTimes(1);
      expect(outbox.deletePublishedBefore).toHaveBeenCalledWith(
        new Date('2026-12-03T12:00:00Z'),
      );

      jest.setSystemTime(new Date('2026-12-10T13:00:00Z'));
      await relay.runPass();
      expect(outbox.deletePublishedBefore).toHaveBeenCalledTimes(2);
    });
  });

  describe('lifecycle', () => {
    it('polls from startup until shutdown, then closes its clients', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([[message(1)]]);
      const client = buildClient();
      const { relay } = buildRelay(outbox, [client]);

      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      expect(outbox.relayBatch).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.pollIntervalMs);
      expect(outbox.relayBatch).toHaveBeenCalledTimes(2);

      await relay.onApplicationShutdown();
      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.pollIntervalMs * 4);
      expect(outbox.relayBatch).toHaveBeenCalledTimes(2);
      expect(client.close).toHaveBeenCalled();
    });

    it('runs a pass right away when nudged', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([]);
      const { relay } = buildRelay(outbox, []);
      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);

      relay.nudge();
      await jest.advanceTimersByTimeAsync(0);

      expect(outbox.relayBatch).toHaveBeenCalledTimes(2);
      await relay.onApplicationShutdown();
    });

    it('runs one more pass when nudged during a pass', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([]);
      let finishPass: () => void;
      outbox.relayBatch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishPass = () => resolve({ published: 0 });
          }),
      );
      const { relay } = buildRelay(outbox, []);
      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);

      relay.nudge();
      finishPass();
      await jest.advanceTimersByTimeAsync(0);

      expect(outbox.relayBatch).toHaveBeenCalledTimes(2);
      await relay.onApplicationShutdown();
    });

    it('does not start without Prisma, which the outbox needs', async () => {
      jest.useFakeTimers();
      process.env.DB_TYPE = 'knex';
      const outbox = buildOutbox([]);
      const { relay } = buildRelay(outbox, []);

      relay.onApplicationBootstrap();
      relay.nudge();
      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.pollIntervalMs * 2);

      expect(outbox.relayBatch).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'Outbox relay not started: it needs DB_TYPE=prisma (Postgres).',
      );
    });
  });
});
