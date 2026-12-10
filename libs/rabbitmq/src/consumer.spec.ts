import type { RmqContext } from '@nestjs/microservices';
import { QueuesEnum } from '@app/shared/enums';
import { queueOptionsFor } from '@app/shared/helpers';
import { CLAIM_LEASE_MS } from '@app/logging/logging.service';
import {
  ack,
  CLAIM_RETRIES_HEADER,
  CLAIM_RETRY_DELAY_MS,
  CLAIM_RETRY_MAX,
  consumerOptions,
  deadLetter,
  retryLater,
  withoutDeathHeaders,
} from './consumer';

function delivery(headers: Record<string, unknown> = {}) {
  const message = {
    fields: { deliveryTag: 4 },
    content: Buffer.from('{"pattern":"send-message","data":{"eventId":7}}'),
    properties: { contentType: 'application/json', headers },
  };
  const channel = {
    ack: jest.fn(),
    nack: jest.fn(),
    assertQueue: jest.fn().mockResolvedValue({}),
    // A confirm channel: the callback runs once the broker has the message.
    sendToQueue: jest.fn(
      (_queue: string, _content: Buffer, _options: object, confirmed) =>
        confirmed(null),
    ),
  };
  const context = {
    getMessage: () => message,
    getChannelRef: () => channel,
  } as unknown as RmqContext;
  return { message, channel, context };
}

describe('consumerOptions', () => {
  it('consumes with manual acks and declares the queue as producers do', () => {
    const options = consumerOptions(QueuesEnum.CHATBOT);

    expect(options).toMatchObject({
      noAck: false,
      nackOnInternalError: true,
      prefetchCount: 0,
    });
    // RabbitMQ refuses to redeclare a queue with other arguments.
    expect(options.queueOptions).toEqual(
      queueOptionsFor(QueuesEnum.CHATBOT).queueOptions,
    );
    expect(options.queueOptions.arguments['x-dead-letter-routing-key']).toBe(
      'chatbot_queue.dlq',
    );
  });
});

describe('ack and deadLetter', () => {
  it('acks the message on the channel it came on', () => {
    const { message, channel, context } = delivery();

    ack(context);

    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('dead-letters the message: rejected, not requeued, once its queue exists', async () => {
    const { message, channel, context } = delivery();

    await deadLetter(context, 'chatbot_queue');

    // Without the queue, the broker would drop the dead letter.
    expect(channel.assertQueue).toHaveBeenCalledWith('chatbot_queue.dlq', {
      durable: true,
    });
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.assertQueue.mock.invocationCallOrder[0]).toBeLessThan(
      channel.nack.mock.invocationCallOrder[0],
    );
  });
});

describe('retryLater', () => {
  it('waits longer than a claim lease, so a dead consumer has lost it by then', () => {
    expect(CLAIM_RETRY_DELAY_MS).toBeGreaterThanOrEqual(CLAIM_LEASE_MS);
  });

  it('sends a copy to <queue>.retry with a per-message delay, then acks', async () => {
    const { message, channel, context } = delivery({ trace: 'kept' });

    await expect(retryLater(context, 'message_worker_queue')).resolves.toBe(
      true,
    );

    // Declared first: a publish to a missing queue is confirmed and dropped.
    expect(channel.assertQueue).toHaveBeenCalledWith(
      'message_worker_queue.retry',
      {
        durable: true,
        arguments: {
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': 'message_worker_queue',
        },
      },
    );
    expect(channel.sendToQueue).toHaveBeenCalledWith(
      'message_worker_queue.retry',
      message.content,
      expect.objectContaining({
        contentType: 'application/json',
        headers: { trace: 'kept', [CLAIM_RETRIES_HEADER]: 1 },
        expiration: String(CLAIM_RETRY_DELAY_MS),
        persistent: true,
      }),
      expect.any(Function),
    );
    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('does not ack the delivery when the broker refuses the copy', async () => {
    const { channel, context } = delivery();
    channel.sendToQueue.mockImplementation((_q, _c, _o, confirmed) =>
      confirmed(new Error('nacked')),
    );

    // Nest dead-letters the delivery when the handler throws.
    await expect(retryLater(context, 'chatbot_queue')).rejects.toThrow(
      'nacked',
    );
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('dead-letters the message once it made every round', async () => {
    const { message, channel, context } = delivery({
      [CLAIM_RETRIES_HEADER]: CLAIM_RETRY_MAX,
    });

    await expect(retryLater(context, 'chatbot_queue')).resolves.toBe(false);

    expect(channel.sendToQueue).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });

  it('counts the rounds in its own header', async () => {
    const { channel, context } = delivery({
      [CLAIM_RETRIES_HEADER]: CLAIM_RETRY_MAX - 1,
      // Ignored: RabbitMQ 4 no longer updates one a client republished.
      'x-death': [
        { queue: 'chatbot_queue.retry', reason: 'expired', count: 99 },
      ],
    });

    await expect(retryLater(context, 'chatbot_queue')).resolves.toBe(true);
    expect(
      (channel.sendToQueue.mock.calls[0][2] as { headers: object }).headers,
    ).toMatchObject({
      [CLAIM_RETRIES_HEADER]: CLAIM_RETRY_MAX,
    });
  });
});

describe('withoutDeathHeaders', () => {
  it('drops the dead-letter history the broker adds, and keeps the rest', () => {
    expect(
      withoutDeathHeaders({
        'x-death': [{ queue: 'chatbot_queue', reason: 'rejected' }],
        'x-first-death-queue': 'chatbot_queue',
        'x-last-death-reason': 'expired',
        [CLAIM_RETRIES_HEADER]: 2,
        trace: 'kept',
      }),
    ).toEqual({ [CLAIM_RETRIES_HEADER]: 2, trace: 'kept' });
    expect(withoutDeathHeaders(undefined)).toEqual({});
  });
});
