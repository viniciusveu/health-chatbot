import { Logger } from '@nestjs/common';
import { HubSpotFeedbackController } from './hubspot-feedback.controller';
import { HubSpotFeedbackSyncService } from './hubspot-feedback-sync.service';

describe('HubSpotFeedbackController', () => {
  it('syncs the rating received from chatbot-core', async () => {
    const syncService = { sync: jest.fn().mockResolvedValue('updated') };
    const controller = new HubSpotFeedbackController(
      syncService as unknown as HubSpotFeedbackSyncService,
    );

    await controller.feedbackReceived({ appointmentId: 42, rating: 5 });

    expect(syncService.sync).toHaveBeenCalledWith({
      appointmentId: 42,
      rating: 5,
    });
  });

  it('logs a failed sync instead of crashing the consumer', async () => {
    const errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const syncService = {
      sync: jest.fn().mockRejectedValue(new Error('HubSpot down')),
    };
    const controller = new HubSpotFeedbackController(
      syncService as unknown as HubSpotFeedbackSyncService,
    );

    await expect(
      controller.feedbackReceived({ appointmentId: 42, rating: 5 }),
    ).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('appointment 42'),
    );
  });
});
