import { QueuesEnum } from '../enums/queues.enum';

/**
 * TTL of integrations_queue. A rating for the CRM is still worth delivering
 * days later, so it outlives a long event-worker outage instead of the 2
 * minutes that suit a patient waiting for a reply. chatbot-core and
 * event-worker must declare the queue with the same value.
 */
export const INTEGRATIONS_QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function rabbitMqUrl(): string {
  return process.env.RABBITMQ_URL || 'amqp://localhost:5672';
}

/**
 * Where the broker moves a message of `queue` that expired or that its
 * consumer rejected (dead letters), through the default exchange.
 */
export function deadLetterQueueOf(queue: string): string {
  return `${queue}.dlq`;
}

export function generateQueueOptions(
  queueName: string,
  ttl: number = 120_000,
): Record<string, any> {
  return {
    urls: [rabbitMqUrl()],
    queue: queueName,
    // Messages are written to disk, so a broker restart does not lose them
    // (the queues are durable too).
    persistent: true,
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': deadLetterQueueOf(queueName),
        'x-message-ttl': ttl,
      },
    },
  };
}

/**
 * Options for `queue` with the TTL every app declares it with. RabbitMQ
 * refuses to redeclare a queue with other arguments (PRECONDITION_FAILED),
 * so code that publishes to any queue, like the outbox relay, uses this.
 */
export function queueOptionsFor(queue: string): Record<string, any> {
  return queue === QueuesEnum.INTEGRATIONS
    ? generateQueueOptions(queue, INTEGRATIONS_QUEUE_TTL_MS)
    : generateQueueOptions(queue);
}
