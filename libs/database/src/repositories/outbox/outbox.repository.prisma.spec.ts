import {
  ROOT_CONTEXT,
  TraceFlags,
  context,
  propagation,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OutboxRepositoryPrisma, saveOutbox } from './outbox.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';

/**
 * These check the statements each method sends. The statements themselves
 * were run against Postgres 16: two relays claiming 100 rows at once got 50
 * each, none twice, and a release or failure under an expired claim changed
 * nothing.
 */
function buildPrisma() {
  const prisma = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  return {
    prisma,
    repository: new OutboxRepositoryPrisma(prisma as unknown as PrismaService),
  };
}

/** The SQL of a tagged-template call, with ? for each value. */
const sqlOf = (mock: jest.Mock, call = 0) =>
  (mock.mock.calls[call][0] as string[]).join('?').replace(/\s+/g, ' ');
const valuesOf = (mock: jest.Mock, call = 0) => mock.mock.calls[call].slice(1);

describe('OutboxRepositoryPrisma', () => {
  it('claims due rows in id order, skipping rows another relay is claiming', async () => {
    const { prisma, repository } = buildPrisma();
    prisma.$queryRaw.mockResolvedValue([
      { id: 3, queue: 'q', pattern: 'p', payload: {}, attempts: 0 },
      { id: 1, queue: 'q', pattern: 'p', payload: {}, attempts: 0 },
    ]);

    const claimed = await repository.claimDue(20, 120_000);

    expect(claimed.map(({ id }) => id)).toEqual([1, 3]);
    const [token] = new Set(claimed.map(({ leaseToken }) => leaseToken));
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    const sql = sqlOf(prisma.$queryRaw);
    expect(sql).toContain(
      'SET available_at = now() + make_interval(secs => ?), lease_token = ?::uuid',
    );
    expect(sql).toContain(
      'WHERE published_at IS NULL AND available_at <= now()',
    );
    expect(sql).toContain('ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('trace_context AS "traceContext"');
    expect(valuesOf(prisma.$queryRaw)).toEqual([120, token, 20]);
  });

  it('gives every claim its own lease token', async () => {
    const { prisma, repository } = buildPrisma();
    prisma.$queryRaw.mockResolvedValue([
      { id: 1, queue: 'q', pattern: 'p', payload: {}, attempts: 0 },
    ]);

    const [first] = await repository.claimDue(20, 120_000);
    const [second] = await repository.claimDue(20, 120_000);

    expect(first.leaseToken).not.toBe(second.leaseToken);
  });

  it('marks a message as published with the database clock', async () => {
    const { prisma, repository } = buildPrisma();

    await repository.markPublished(7);

    expect(sqlOf(prisma.$executeRaw)).toContain(
      'SET published_at = now() WHERE id = ?',
    );
    expect(valuesOf(prisma.$executeRaw)).toEqual([7]);
  });

  it('records a failure and returns when the message is due again', async () => {
    const { prisma, repository } = buildPrisma();
    const retryAt = new Date('2026-12-10T12:00:02Z');
    prisma.$queryRaw.mockResolvedValue([{ available_at: retryAt }]);

    await expect(
      repository.markFailed(
        { id: 7, leaseToken: 'lease-a' },
        2_000,
        'Error ECONNREFUSED',
      ),
    ).resolves.toBe(retryAt);

    const sql = sqlOf(prisma.$queryRaw);
    expect(sql).toContain('attempts = attempts + 1');
    expect(sql).toContain('available_at = now() + make_interval(secs => ?)');
    expect(sql).toContain('WHERE id = ? AND lease_token = ?::uuid');
    expect(valuesOf(prisma.$queryRaw)).toEqual([
      2,
      'Error ECONNREFUSED',
      7,
      'lease-a',
    ]);
  });

  it('records nothing for a failure under a claim that was taken over', async () => {
    const { prisma, repository } = buildPrisma();
    prisma.$queryRaw.mockResolvedValue([]);

    await expect(
      repository.markFailed({ id: 7, leaseToken: 'expired' }, 2_000, 'Error'),
    ).resolves.toBeUndefined();
  });

  it('releases only messages still unpublished, and skips an empty list', async () => {
    const { prisma, repository } = buildPrisma();

    await repository.release([]);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();

    await repository.release([
      { id: 2, leaseToken: 'lease-a' },
      { id: 3, leaseToken: 'lease-a' },
    ]);
    expect(sqlOf(prisma.$executeRaw)).toContain(
      'SET available_at = now() WHERE id = ANY(?) AND lease_token = ?::uuid AND published_at IS NULL',
    );
    expect(valuesOf(prisma.$executeRaw)).toEqual([[2, 3], 'lease-a']);
  });

  it('deletes messages published longer ago than the retention', async () => {
    const { prisma, repository } = buildPrisma();
    prisma.$executeRaw.mockResolvedValue(4);

    await expect(
      repository.deletePublishedOlderThan(7 * 24 * 60 * 60 * 1000),
    ).resolves.toBe(4);
    expect(sqlOf(prisma.$executeRaw)).toContain(
      'WHERE published_at < now() - make_interval(secs => ?)',
    );
    expect(valuesOf(prisma.$executeRaw)).toEqual([604_800]);
  });
});

describe('saveOutbox', () => {
  const buildTx = () => ({
    outboxMessage: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
  });
  const messages = [
    { queue: 'chatbot_queue', pattern: 'appointment-created', payload: {} },
    { queue: 'integrations_queue', pattern: 'feedback-received', payload: {} },
  ];

  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  });
  afterAll(() => {
    propagation.disable();
    context.disable();
  });

  it('saves the current trace with each message, for its consumer to continue', async () => {
    const tx = buildTx();
    const request = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      traceFlags: TraceFlags.SAMPLED,
    });

    await context.with(request, () =>
      saveOutbox(tx as unknown as Prisma.TransactionClient, messages),
    );

    const traceContext = {
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    };
    expect(tx.outboxMessage.createMany).toHaveBeenCalledWith({
      data: messages.map((message) => ({ ...message, traceContext })),
    });
  });

  it('saves no trace context outside a trace', async () => {
    const tx = buildTx();

    await saveOutbox(tx as unknown as Prisma.TransactionClient, messages);

    const [{ data }] = tx.outboxMessage.createMany.mock.calls[0];
    expect(data.map((row: object) => 'traceContext' in row)).toEqual([
      false,
      false,
    ]);
  });
});
