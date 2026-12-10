import { Logger } from '@nestjs/common';
import { RmqContext } from '@nestjs/microservices';
import { HubSpotFeedbackController } from './hubspot-feedback.controller';
import { HubSpotFeedbackSyncService } from './hubspot-feedback-sync.service';

function rmqContext() {
  const message = { content: Buffer.from('{}') };
  const channel = { ack: jest.fn() };
  const context = {
    getChannelRef: () => channel,
    getMessage: () => message,
  } as unknown as RmqContext;
  return { context, channel, message };
}

describe('HubSpotFeedbackController', () => {
  afterEach(() => jest.restoreAllMocks());

  it('syncs the rating received from chatbot-core and acknowledges it', async () => {
    const syncService = { sync: jest.fn().mockResolvedValue('updated') };
    const controller = new HubSpotFeedbackController(
      syncService as unknown as HubSpotFeedbackSyncService,
    );
    const { context, channel, message } = rmqContext();

    await controller.feedbackReceived(
      { appointmentId: 42, rating: 5 },
      context,
    );

    expect(syncService.sync).toHaveBeenCalledWith({
      appointmentId: 42,
      rating: 5,
    });
    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('acknowledges only after the sync finishes', async () => {
    let finishSync: () => void = () => {};
    const syncService = {
      sync: jest.fn(
        () => new Promise<void>((resolve) => (finishSync = resolve)),
      ),
    };
    const controller = new HubSpotFeedbackController(
      syncService as unknown as HubSpotFeedbackSyncService,
    );
    const { context, channel } = rmqContext();

    const handling = controller.feedbackReceived(
      { appointmentId: 42, rating: 5 },
      context,
    );
    await Promise.resolve();
    expect(channel.ack).not.toHaveBeenCalled();

    finishSync();
    await handling;
    expect(channel.ack).toHaveBeenCalledTimes(1);
  });

  it('logs a failed sync and still acknowledges, so the queue moves on', async () => {
    const errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const syncService = {
      sync: jest.fn().mockRejectedValue(new Error('HubSpot down')),
    };
    const controller = new HubSpotFeedbackController(
      syncService as unknown as HubSpotFeedbackSyncService,
    );
    const { context, channel } = rmqContext();

    await expect(
      controller.feedbackReceived({ appointmentId: 42, rating: 5 }, context),
    ).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('appointment 42'),
    );
    expect(channel.ack).toHaveBeenCalledTimes(1);
  });
});
