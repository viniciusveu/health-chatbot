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

  it('logs the pattern and event id, never the payload', async () => {
    const payload = {
      eventId: 7,
      contact: '5511999990000',
      message: 'estou com dor no peito',
    };
    const failure = Object.assign(
      new Error(`could not route ${JSON.stringify(payload)}`),
      { code: 'ECONNRESET' },
    );
    const { client } = buildClient(throwError(() => failure));

    await expect(client.emit('send-message', payload)).rejects.toThrow();

    expect(Logger.log).toHaveBeenCalledWith(
      '📤 Emitting pattern "send-message" (event 7)',
    );
    expect(Logger.error).toHaveBeenCalledWith(
      '❌ Error emitting "send-message" to the queue: Error ECONNRESET',
      expect.stringContaining('at '),
    );
    const logged = JSON.stringify([
      (Logger.log as jest.Mock).mock.calls,
      (Logger.error as jest.Mock).mock.calls,
    ]);
    expect(logged).not.toContain(payload.contact);
    expect(logged).not.toContain(payload.message);
  });
});
