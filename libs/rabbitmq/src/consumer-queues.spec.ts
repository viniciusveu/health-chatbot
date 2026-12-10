import { Logger } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { ConsumerQueues } from './consumer-queues';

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

describe('ConsumerQueues', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  it('declares <queue>.dlq and <queue>.retry on every connect', async () => {
    const fake = fakeConnection();
    const connect = jest.fn(
      () => fake.connection as unknown as AmqpConnectionManager,
    );
    const queues = new ConsumerQueues('chatbot_queue', connect);

    queues.onApplicationBootstrap();
    const channel = { assertQueue: jest.fn().mockResolvedValue({}) };
    await fake.connected(channel);
    await fake.connected(channel);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(channel.assertQueue).toHaveBeenCalledTimes(4);
    expect(channel.assertQueue).toHaveBeenCalledWith('chatbot_queue.dlq', {
      durable: true,
    });
    // Its expired messages go back to the queue they came from.
    expect(channel.assertQueue).toHaveBeenCalledWith('chatbot_queue.retry', {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': 'chatbot_queue',
      },
    });
  });

  it('logs a failed declaration instead of crashing the process', () => {
    const fake = fakeConnection();
    const queues = new ConsumerQueues(
      'chatbot_queue',
      () => fake.connection as unknown as AmqpConnectionManager,
    );
    queues.onApplicationBootstrap();

    // An 'error' event without a listener would throw.
    expect(() =>
      fake.channelWrapper.emit('error', new Error('PRECONDITION_FAILED')),
    ).not.toThrow();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('Could not declare the queues of chatbot_queue'),
    );
  });

  it('closes the connection on shutdown', async () => {
    const fake = fakeConnection();
    const queues = new ConsumerQueues(
      'chatbot_queue',
      () => fake.connection as unknown as AmqpConnectionManager,
    );
    queues.onApplicationBootstrap();

    await queues.onModuleDestroy();

    expect(fake.connection.close).toHaveBeenCalledTimes(1);
  });
});
