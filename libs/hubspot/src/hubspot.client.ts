import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseNonNegativeNumber, retryWithBackoff } from '@app/shared/helpers';

const DEFAULT_BASE_URL = 'https://api.hubapi.com';
const DEFAULT_API_VERSION = '2026-09';
/** HubSpot object type id for deals. */
const DEALS_OBJECT_TYPE = '0-3';
/** HubSpot batch endpoints accept at most 100 inputs per request. */
export const HUBSPOT_BATCH_LIMIT = 100;

export interface HubSpotRecord {
  id: string;
  properties: Record<string, string | null>;
}

export class HubSpotApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HubSpot API responded ${status}: ${body}`);
  }
}

/**
 * Reads are idempotent, so unlike Twilio sends they can be retried on any
 * transient failure: rate limiting (429), server errors (5xx) and network
 * errors (fetch rejects with a TypeError).
 */
export function isRetryableHubSpotError(error: unknown): boolean {
  if (error instanceof HubSpotApiError) {
    return error.status === 429 || error.status >= 500;
  }
  return error instanceof TypeError;
}

/**
 * Thin client for the HubSpot CRM API, authenticated with a bearer access
 * token (service key or app access token).
 */
@Injectable()
export class HubSpotClient {
  private readonly logger = new Logger(HubSpotClient.name);

  constructor(private readonly configService: ConfigService) {}

  async batchReadDeals(
    ids: string[],
    properties: string[],
  ): Promise<HubSpotRecord[]> {
    const results: HubSpotRecord[] = [];

    for (let i = 0; i < ids.length; i += HUBSPOT_BATCH_LIMIT) {
      const inputs = ids
        .slice(i, i + HUBSPOT_BATCH_LIMIT)
        .map((id) => ({ id }));

      const response = await this.request<{ results: HubSpotRecord[] }>(
        'POST',
        `/crm/objects/${this.apiVersion}/${DEALS_OBJECT_TYPE}/batch/read`,
        { inputs, properties, propertiesWithHistory: [] },
      );
      results.push(...response.results);
    }

    return results;
  }

  private get apiVersion(): string {
    return (
      this.configService.get<string>('HUBSPOT_API_VERSION') ??
      DEFAULT_API_VERSION
    );
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const baseUrl =
      this.configService.get<string>('HUBSPOT_BASE_URL') ?? DEFAULT_BASE_URL;
    const token = this.configService.getOrThrow<string>('HUBSPOT_ACCESS_TOKEN');

    return retryWithBackoff(
      async () => {
        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });

        if (!response.ok) {
          throw new HubSpotApiError(response.status, await response.text());
        }

        return (await response.json()) as T;
      },
      {
        retries: 3,
        baseDelayMs: parseNonNegativeNumber(
          this.configService.get('HUBSPOT_RETRY_BASE_DELAY_MS'),
          500,
        ),
        maxDelayMs: 5_000,
        shouldRetry: isRetryableHubSpotError,
        onRetry: (error, attempt, delayMs) =>
          this.logger.warn(
            `HubSpot ${method} ${path} failed (attempt ${attempt}): ${error}. Retrying in ${delayMs}ms`,
          ),
      },
    );
  }
}
