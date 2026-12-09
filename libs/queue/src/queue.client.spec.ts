import { ClientProxy } from '@nestjs/microservices';
import { Logger } from '@nestjs/common';
import { Observable, of, throwError } from 'rxjs';
import { QueueClient } from './queue.client';

jest.spyOn(Logger, 'log').mockImplementation(() => {});
jest.spyOn(Logger, 'error').mockImplementation(() => {});

function buildClient(emitResult: Observable<unknown>) {
  const proxy = {
    connect: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
    emit: jest.fn().mockReturnValue(emitResult),
  };
  return { client: new QueueClient(proxy as unknown as ClientProxy), proxy };
}

describe('QueueClient', () => {
  it('connects and closes the underlying client with the module lifecycle', async () => {
    const { client, proxy } = buildClient(of(undefined));

    await client.onModuleInit();
    await client.onModuleDestroy();

    expect(proxy.connect).toHaveBeenCalledTimes(1);
    expect(proxy.close).toHaveBeenCalledTimes(1);
  });

  it('resolves once the broker confirms the publish', async () => {
    const { client, proxy } = buildClient(of(undefined));

    await expect(
      client.emit('appointment-created', { eventId: 1 }),
    ).resolves.toBeUndefined();
    expect(proxy.emit).toHaveBeenCalledWith('appointment-created', {
      eventId: 1,
    });
  });

  it('rejects when the broker fails to accept the event', async () => {
    const brokerError = new Error('channel closed');
    const { client } = buildClient(throwError(() => brokerError));

    await expect(
      client.emit('appointment-created', { eventId: 1 }),
    ).rejects.toThrow(brokerError);
  });
});
