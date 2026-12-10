export function generateQueueOptions(
  queueName: string,
  ttl: number = 120_000,
): Record<string, any> {
  return {
    urls: [process.env.RABBITMQ_URL || 'amqp://localhost:5672'],
    queue: queueName,
    // Messages are written to disk, so a broker restart does not lose them
    // (the queues are durable too).
    persistent: true,
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': `${queueName}.dlq`,
        'x-message-ttl': ttl,
      },
    },
  };
}
