import type { RmqContext } from '@nestjs/microservices';
import { QueuesEnum } from '@app/shared/enums';
import { queueOptionsFor } from '@app/shared/helpers';
import { CLAIM_LEASE_MS } from '@app/logging/logging.service';
import {
  ack,
  CLAIM_RETRY_DELAY_MS,
  CLAIM_RETRY_MAX,
  consumerOptions,
  deadLetter,
  retryLater,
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

  it('dead-letters the message: rejected, not requeued', () => {
    const { message, channel, context } = delivery();

    deadLetter(context);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });
});

describe('retryLater', () => {
  it('waits longer than a claim lease, so a dead consumer has lost it by then', () => {
    expect(CLAIM_RETRY_DELAY_MS).toBeGreaterThanOrEqual(CLAIM_LEASE_MS);
  });

  it('sends a copy to <queue>.retry with a per-message delay, then acks', async () => {
    const { message, channel, context } = delivery();

    await expect(retryLater(context, 'message_worker_queue')).resolves.toBe(
      true,
    );

    expect(channel.sendToQueue).toHaveBeenCalledWith(
      'message_worker_queue.retry',
      message.content,
      expect.objectContaining({
        contentType: 'application/json',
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
      'x-death': [
        // Counted by the broker each time the copy expired back.
        {
          queue: 'chatbot_queue.retry',
          reason: 'expired',
          count: CLAIM_RETRY_MAX,
        },
        { queue: 'chatbot_queue', reason: 'rejected', count: 1 },
      ],
    });

    await expect(retryLater(context, 'chatbot_queue')).resolves.toBe(false);

    expect(channel.sendToQueue).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });

  it('keeps retrying before the last round', async () => {
    const { channel, context } = delivery({
      'x-death': [
        {
          queue: 'chatbot_queue.retry',
          reason: 'expired',
          count: CLAIM_RETRY_MAX - 1,
        },
      ],
    });

    await expect(retryLater(context, 'chatbot_queue')).resolves.toBe(true);
    expect(channel.sendToQueue).toHaveBeenCalledTimes(1);
  });
});
