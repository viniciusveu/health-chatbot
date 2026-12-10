import { ClientProxy } from '@nestjs/microservices';
import { NEVER, of, throwError } from 'rxjs';
import { InternalContextOptions } from '@app/shared/enums';
import {
  IntegrationsGateway,
  PUBLISH_TIMEOUT_MS,
} from './integrations.gateway';

describe('IntegrationsGateway', () => {
  it('publishes feedback-received with the rating', async () => {
    const client = { emit: jest.fn().mockReturnValue(of(undefined)) };
    const gateway = new IntegrationsGateway(client as unknown as ClientProxy);

    await gateway.feedbackReceived({ appointmentId: 42, rating: 4 });

    expect(client.emit).toHaveBeenCalledWith(
      InternalContextOptions.FEEDBACK_RECEIVED,
      { appointmentId: 42, rating: 4 },
    );
  });

  it('rejects when the broker refuses the message', async () => {
    const client = {
      emit: jest.fn().mockReturnValue(throwError(() => new Error('closed'))),
    };
    const gateway = new IntegrationsGateway(client as unknown as ClientProxy);

    await expect(
      gateway.feedbackReceived({ appointmentId: 42, rating: 4 }),
    ).rejects.toThrow('closed');
  });

  it('gives up when the broker does not answer, so the patient still gets a reply', async () => {
    jest.useFakeTimers();
    try {
      const client = { emit: jest.fn().mockReturnValue(NEVER) };
      const gateway = new IntegrationsGateway(client as unknown as ClientProxy);

      const publishing = gateway.feedbackReceived({
        appointmentId: 42,
        rating: 4,
      });
      jest.advanceTimersByTime(PUBLISH_TIMEOUT_MS);

      await expect(publishing).rejects.toThrow('Timeout');
    } finally {
      jest.useRealTimers();
    }
  });
});
