import { Logger } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { DeadLetterQueue } from './dead-letter-queue';

function fakeConnection() {
  const channelWrapper = new EventEmitter();
  let setup: ((channel: unknown) => Promise<void>) | undefined;
  const connection = {
    createChannel: jest.fn((options: { setup: typeof setup }) => {
      setup = options.setup;
      return channelWrapper;
    }),
    close: jest.fn().mockResolvedValue(undefined),
  };
  return {
    connection,
    channelWrapper,
    /** Runs the setup as amqp-connection-manager does on each (re)connect */
    connected: (channel: unknown) => setup!(channel),
  };
}

describe('DeadLetterQueue', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  it('declares <queue>.dlq as a durable queue on every connect', async () => {
    const fake = fakeConnection();
    const connect = jest.fn(
      () => fake.connection as unknown as AmqpConnectionManager,
    );
    const dlq = new DeadLetterQueue('chatbot_queue', connect);

    dlq.onApplicationBootstrap();
    const channel = { assertQueue: jest.fn().mockResolvedValue({}) };
    await fake.connected(channel);
    await fake.connected(channel);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(channel.assertQueue).toHaveBeenCalledTimes(2);
    expect(channel.assertQueue).toHaveBeenCalledWith('chatbot_queue.dlq', {
      durable: true,
    });
  });

  it('logs a failed declaration instead of crashing the process', () => {
    const fake = fakeConnection();
    const dlq = new DeadLetterQueue(
      'chatbot_queue',
      () => fake.connection as unknown as AmqpConnectionManager,
    );
    dlq.onApplicationBootstrap();

    // An 'error' event without a listener would throw.
    expect(() =>
      fake.channelWrapper.emit('error', new Error('PRECONDITION_FAILED')),
    ).not.toThrow();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('Could not declare chatbot_queue.dlq'),
    );
  });

  it('closes the connection on shutdown', async () => {
    const fake = fakeConnection();
    const dlq = new DeadLetterQueue(
      'chatbot_queue',
      () => fake.connection as unknown as AmqpConnectionManager,
    );
    dlq.onApplicationBootstrap();

    await dlq.onModuleDestroy();

    expect(fake.connection.close).toHaveBeenCalledTimes(1);
  });
});
