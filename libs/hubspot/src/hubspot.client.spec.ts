import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HubSpotApiError,
  HubSpotClient,
  isRetryableHubSpotError,
} from './hubspot.client';
import { describeError } from '@app/shared/helpers';

const ENV: Record<string, string> = {
  HUBSPOT_ACCESS_TOKEN: 'test-token',
  HUBSPOT_RETRY_BASE_DELAY_MS: '0',
};

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function buildClient() {
  const configService = {
    get: (key: string) => ENV[key],
    getOrThrow: (key: string) => ENV[key],
  } as unknown as ConfigService;
  return new HubSpotClient(configService);
}

describe('HubSpotApiError', () => {
  it("names HubSpot's error category, for logs that cannot show the body", () => {
    const body = JSON.stringify({
      status: 'error',
      category: 'VALIDATION_ERROR',
      message: 'Property values were not valid: phone 5511999990000',
    });

    const error = new HubSpotApiError(400, body);

    expect(error.code).toBe('VALIDATION_ERROR');
    expect(describeError(error)).toBe('HubSpotApiError 400 VALIDATION_ERROR');
  });

  it('has no code when the body is not HubSpot JSON', () => {
    expect(new HubSpotApiError(502, '<html>Bad gateway</html>').code).toBe(
      undefined,
    );
  });
});

describe('isRetryableHubSpotError', () => {
  it.each([429, 500, 502, 503])('retries HTTP %i', (status) => {
    expect(isRetryableHubSpotError(new HubSpotApiError(status, ''))).toBe(true);
  });

  it.each([400, 401, 403, 404])('does not retry HTTP %i', (status) => {
    expect(isRetryableHubSpotError(new HubSpotApiError(status, ''))).toBe(
      false,
    );
  });

  it('retries network failures', () => {
    expect(isRetryableHubSpotError(new TypeError('fetch failed'))).toBe(true);
  });
});

describe('HubSpotClient.batchReadDeals', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => fetchMock.mockRestore());

  it('reads deals in one authenticated batch request', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        status: 'COMPLETE',
        results: [{ id: '10', properties: { dealstage: 'closedwon' } }],
      }),
    );

    const deals = await buildClient().batchReadDeals(['10'], ['dealstage']);

    expect(deals).toEqual([
      { id: '10', properties: { dealstage: 'closedwon' } },
    ]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://api.hubapi.com/crm/objects/2026-09/0-3/batch/read',
    );
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({
      inputs: [{ id: '10' }],
      properties: ['dealstage'],
      propertiesWithHistory: [],
    });
  });

  it('splits more than 100 ids into several requests', async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse(200, { results: [] }),
    );
    const ids = Array.from({ length: 150 }, (_, i) => String(i));

    await buildClient().batchReadDeals(ids, ['dealstage']);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).inputs).toHaveLength(
      100,
    );
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).inputs).toHaveLength(50);
  });

  it('retries when HubSpot is rate limiting', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(429, { message: 'rate limited' }))
      .mockResolvedValueOnce(jsonResponse(200, { results: [] }));

    await expect(
      buildClient().batchReadDeals(['10'], ['dealstage']),
    ).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails fast on authentication errors', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { message: 'bad token' }));

    await expect(
      buildClient().batchReadDeals(['10'], ['dealstage']),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('HubSpotClient deal search and update', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => fetchMock.mockRestore());

  it('searches deals by an exact property value', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        total: 1,
        results: [{ id: '10', properties: { appointment_id: '42' } }],
      }),
    );

    const ids = await buildClient().searchDealIds('appointment_id', '42');

    expect(ids).toEqual(['10']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.hubapi.com/crm/objects/2026-09/0-3/search');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      filterGroups: [
        {
          filters: [
            { propertyName: 'appointment_id', operator: 'EQ', value: '42' },
          ],
        },
      ],
      properties: ['appointment_id'],
      sorts: [],
      limit: 10,
    });
  });

  it('updates only the given deal properties', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { id: '10', properties: { patient_rating: '4' } }),
    );

    await buildClient().updateDeal('10', { patient_rating: '4' });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.hubapi.com/crm/objects/2026-09/0-3/10');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({
      properties: { patient_rating: '4' },
    });
  });

  it('retries an update when HubSpot has a server error', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(502, { message: 'bad gateway' }))
      .mockResolvedValueOnce(jsonResponse(200, { id: '10', properties: {} }));

    await buildClient().updateDeal('10', { patient_rating: '4' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
