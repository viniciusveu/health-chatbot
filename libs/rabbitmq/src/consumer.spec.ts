import type { RmqContext } from '@nestjs/microservices';
import { QueuesEnum } from '@app/shared/enums';
import { queueOptionsFor } from '@app/shared/helpers';
import { ack, consumerOptions, deadLetter } from './consumer';

function delivery() {
  const message = { fields: { deliveryTag: 4 } };
  const channel = { ack: jest.fn(), nack: jest.fn() };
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
      prefetchCount: 10,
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
