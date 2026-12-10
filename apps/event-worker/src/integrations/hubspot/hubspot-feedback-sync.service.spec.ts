import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HubSpotClient } from '@app/hubspot';
import type { FeedbackReceivedDto } from '@app/shared/dtos';
import { HubSpotFeedbackSyncService } from './hubspot-feedback-sync.service';

jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

describe('HubSpotFeedbackSyncService', () => {
  let client: { searchDealIds: jest.Mock; updateDeal: jest.Mock };

  function buildService(env: Record<string, string> = {}) {
    const values = { HUBSPOT_ACCESS_TOKEN: 'pat-test', ...env };
    const configService = {
      get: (key: string) => values[key],
    } as unknown as ConfigService;
    return new HubSpotFeedbackSyncService(
      client as unknown as HubSpotClient,
      configService,
    );
  }

  beforeEach(() => {
    client = {
      searchDealIds: jest.fn().mockResolvedValue(['10']),
      updateDeal: jest.fn().mockResolvedValue(undefined),
    };
  });

  it('writes the rating to the deal of the appointment', async () => {
    const result = await buildService().sync({ appointmentId: 42, rating: 4 });

    expect(result).toBe('updated');
    expect(client.searchDealIds).toHaveBeenCalledWith(
      'appointment_id',
      '42',
      2,
    );
    expect(client.updateDeal).toHaveBeenCalledWith('10', {
      patient_rating: '4',
    });
  });

  it('uses the configured property names', async () => {
    await buildService({
      HUBSPOT_APPOINTMENT_ID_PROPERTY: 'clinic_appointment',
      HUBSPOT_RATING_PROPERTY: 'nps_score',
    }).sync({ appointmentId: 42, rating: 0 });

    expect(client.searchDealIds).toHaveBeenCalledWith(
      'clinic_appointment',
      '42',
      2,
    );
    expect(client.updateDeal).toHaveBeenCalledWith('10', { nps_score: '0' });
  });

  it('skips appointments that did not come from HubSpot', async () => {
    client.searchDealIds.mockResolvedValueOnce([]);

    expect(await buildService().sync({ appointmentId: 42, rating: 4 })).toBe(
      'no_deal',
    );
    expect(client.updateDeal).not.toHaveBeenCalled();
  });

  it('does not guess when several deals share the appointment id', async () => {
    client.searchDealIds.mockResolvedValueOnce(['10', '11']);

    expect(await buildService().sync({ appointmentId: 42, rating: 4 })).toBe(
      'ambiguous',
    );
    expect(client.updateDeal).not.toHaveBeenCalled();
  });

  it.each([
    [{ appointmentId: 42, rating: 6 }],
    [{ appointmentId: 42, rating: -1 }],
    [{ appointmentId: 42, rating: 3.5 }],
    [{ appointmentId: '42', rating: 4 }],
    [{ rating: 4 }],
    [null],
  ])('ignores an invalid event %p', async (feedback) => {
    const result = await buildService().sync(
      feedback as unknown as FeedbackReceivedDto,
    );

    expect(result).toBe('invalid');
    expect(client.searchDealIds).not.toHaveBeenCalled();
  });

  it('lets HubSpot failures propagate to the caller', async () => {
    client.updateDeal.mockRejectedValueOnce(new Error('HubSpot API 401'));

    await expect(
      buildService().sync({ appointmentId: 42, rating: 4 }),
    ).rejects.toThrow('401');
  });

  it('does nothing when HubSpot is not configured', async () => {
    const result = await buildService({ HUBSPOT_ACCESS_TOKEN: '' }).sync({
      appointmentId: 42,
      rating: 4,
    });

    expect(result).toBe('disabled');
    expect(client.searchDealIds).not.toHaveBeenCalled();
  });

  it('falls back to the default properties when they are left empty', async () => {
    await buildService({
      HUBSPOT_APPOINTMENT_ID_PROPERTY: '',
      HUBSPOT_RATING_PROPERTY: '',
    }).sync({ appointmentId: 42, rating: 4 });

    expect(client.searchDealIds).toHaveBeenCalledWith(
      'appointment_id',
      '42',
      2,
    );
    expect(client.updateDeal).toHaveBeenCalledWith('10', {
      patient_rating: '4',
    });
  });
});
