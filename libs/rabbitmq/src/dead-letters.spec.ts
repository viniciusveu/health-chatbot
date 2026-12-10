import {
  type DeadLetterChannel,
  listDeadLetters,
  replayDeadLetters,
} from './dead-letters';
import { formatDeadLetters, parseCommand } from './dead-letters.cli';

/** A dead-letter queue in memory, with a confirm channel over it */
function fakeBroker(count: number) {
  const dlq = Array.from({ length: count }, (_, i) => ({
    content: Buffer.from(
      JSON.stringify({
        pattern: 'send-message',
        data: { eventId: i + 1, contact: '+5511999990000', message: 'oi' },
      }),
    ),
    properties: {
      contentType: 'application/json',
      expiration: '60000',
      headers: {
        'claim-retries': 15,
        'x-death': [
          {
            queue: 'message_worker_queue',
            reason: 'rejected',
            count: 1,
            time: { '!': 'timestamp', value: 1_765_400_000 + i },
          },
        ],
      },
    },
  }));
  const unacked = new Set<unknown>();
  const published: { queue: string; options: Record<string, any> }[] = [];
  const channel = {
    get: jest.fn(async () => {
      const message = dlq.shift();
      if (!message) return false as const;
      unacked.add(message);
      return message;
    }),
    ack: jest.fn((message) => unacked.delete(message)),
    nack: jest.fn((message, _allUpTo, requeue) => {
      unacked.delete(message);
      if (requeue) dlq.push(message);
    }),
    sendToQueue: jest.fn((queue, _content, options, confirmed) => {
      published.push({ queue, options });
      confirmed(null);
      return true;
    }),
  };
  return {
    dlq,
    unacked,
    published,
    channel: channel as unknown as DeadLetterChannel & typeof channel,
  };
}

describe('listDeadLetters', () => {
  it('describes the dead letters without their payload, and leaves them in place', async () => {
    const broker = fakeBroker(3);

    const letters = await listDeadLetters(
      broker.channel,
      'message_worker_queue',
      2,
    );

    expect(letters).toEqual([
      {
        position: 1,
        pattern: 'send-message',
        eventId: 1,
        appointmentId: undefined,
        reason: 'rejected',
        deadLetteredAt: new Date(1_765_400_000 * 1000),
      },
      expect.objectContaining({ position: 2, eventId: 2 }),
    ]);
    expect(JSON.stringify(letters)).not.toContain('5511999990000');
    expect(broker.channel.get).toHaveBeenCalledWith(
      'message_worker_queue.dlq',
      { noAck: false },
    );
    // Put back, nothing left unacked.
    expect(broker.dlq).toHaveLength(3);
    expect(broker.unacked.size).toBe(0);
  });
});

describe('listDeadLetters, after a retry round', () => {
  it("reports why the message left the queue, not the retry queue's entry", async () => {
    const broker = fakeBroker(1);
    broker.dlq[0].properties.headers['x-death'] = [
      {
        queue: 'message_worker_queue.retry',
        reason: 'expired',
        count: 1,
        time: { '!': 'timestamp', value: 1 },
      },
      {
        queue: 'message_worker_queue',
        reason: 'rejected',
        count: 1,
        time: { '!': 'timestamp', value: 2 },
      },
    ];

    const [letter] = await listDeadLetters(
      broker.channel,
      'message_worker_queue',
      1,
    );

    expect(letter).toMatchObject({
      reason: 'rejected',
      deadLetteredAt: new Date(2000),
    });
  });
});

describe('replayDeadLetters', () => {
  it('moves up to the limit back to the queue, each acked after its confirm', async () => {
    const broker = fakeBroker(3);

    await expect(
      replayDeadLetters(broker.channel, 'message_worker_queue', 2),
    ).resolves.toBe(2);

    expect(broker.published.map(({ queue }) => queue)).toEqual([
      'message_worker_queue',
      'message_worker_queue',
    ]);
    expect(broker.dlq).toHaveLength(1);
    expect(broker.unacked.size).toBe(0);
  });

  it('gives a replayed message a fresh start: no retry count, expiry or dead-letter history', async () => {
    const broker = fakeBroker(1);
    Object.assign(broker.dlq[0].properties.headers, {
      'x-first-death-reason': 'expired',
      'x-last-death-queue': 'message_worker_queue',
      trace: 'kept',
    });

    await replayDeadLetters(broker.channel, 'message_worker_queue', 10);

    const [{ options }] = broker.published;
    // RabbitMQ 4 would not update them: they would go stale.
    expect(options.headers).toEqual({ trace: 'kept' });
    expect(options).not.toHaveProperty('expiration');
    expect(options).toMatchObject({
      contentType: 'application/json',
      persistent: true,
    });
  });

  it('reports why the broker refused a copy, even if the channel closed', async () => {
    const broker = fakeBroker(1);
    broker.channel.sendToQueue.mockImplementationOnce(
      (_q, _c, _o, confirmed) => {
        confirmed(new Error('NOT_FOUND - no queue'));
        return true;
      },
    );
    broker.channel.nack.mockImplementationOnce(() => {
      throw new Error('Channel closed');
    });

    await expect(
      replayDeadLetters(broker.channel, 'message_worker_queue', 10),
    ).rejects.toThrow('NOT_FOUND - no queue');
  });

  it('stops when the queue is empty', async () => {
    const broker = fakeBroker(1);

    await expect(
      replayDeadLetters(broker.channel, 'message_worker_queue', 10),
    ).resolves.toBe(1);
  });

  it('keeps a dead letter whose copy the broker refused', async () => {
    const broker = fakeBroker(2);
    broker.channel.sendToQueue.mockImplementationOnce(
      (_q, _c, _o, confirmed) => {
        confirmed(new Error('nacked'));
        return true;
      },
    );

    await expect(
      replayDeadLetters(broker.channel, 'message_worker_queue', 10),
    ).rejects.toThrow('nacked');
    expect(broker.dlq).toHaveLength(2);
    expect(broker.unacked.size).toBe(0);
  });
});

describe('dlq command', () => {
  it.each([
    [
      ['list', 'chatbot_queue'],
      { action: 'list', queue: 'chatbot_queue', limit: 20 },
    ],
    [
      ['replay', 'message_worker_queue'],
      { action: 'replay', queue: 'message_worker_queue', limit: 10 },
    ],
    [
      ['replay', 'integrations_queue', '--limit', '3'],
      { action: 'replay', queue: 'integrations_queue', limit: 3 },
    ],
  ])('parses %p', (args, command) => {
    expect(parseCommand(args)).toEqual(command);
  });

  it.each([
    [[], 'Usage'],
    [['purge', 'chatbot_queue'], 'Usage'],
    // The Python worker hands off its dead letters itself.
    [['replay', 'assistant_queue'], 'Unknown queue "assistant_queue"'],
    [['replay', 'chatbot_queue', '--limit', '0'], '--limit'],
    [['replay', 'chatbot_queue', '--limit', 'all'], '--limit'],
    [['replay', 'chatbot_queue', '--max', '3'], '--limit'],
    // An ignored option would still move messages.
    [['replay', 'chatbot_queue', '--limit', '5', '--dry-run'], '--limit'],
  ])('refuses %p', (args, message) => {
    expect(() => parseCommand(args)).toThrow(message);
  });

  it('names a rating by its appointment, which has no eventId', () => {
    expect(
      formatDeadLetters('integrations_queue', [
        { position: 1, pattern: 'feedback-received', appointmentId: 2 },
      ]),
    ).toBe(
      'integrations_queue.dlq, oldest first:\n#1  feedback-received  appointment 2  ?',
    );
  });

  it('prints one line per dead letter, or that the queue is empty', () => {
    expect(formatDeadLetters('chatbot_queue', [])).toBe(
      'chatbot_queue.dlq is empty.',
    );
    expect(
      formatDeadLetters('chatbot_queue', [
        {
          position: 1,
          pattern: 'message-received',
          eventId: 42,
          reason: 'expired',
          deadLetteredAt: new Date('2026-12-10T22:00:00Z'),
        },
      ]),
    ).toBe(
      'chatbot_queue.dlq, oldest first:\n#1  message-received  event 42  expired  2026-12-10T22:00:00.000Z',
    );
  });
});
