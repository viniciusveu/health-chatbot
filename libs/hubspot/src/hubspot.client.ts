import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  describeError,
  parseNonNegativeNumber,
  retryWithBackoff,
} from '@app/shared/helpers';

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
  /**
   * HubSpot's error category, such as VALIDATION_ERROR or OBJECT_NOT_FOUND:
   * enough to tell failures apart in a log line, which cannot hold the body
   * because the body can echo a record's values.
   */
  readonly code?: string;

  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HubSpot API responded ${status}: ${body}`);
    this.code = categoryOf(body);
  }
}

function categoryOf(body: string): string | undefined {
  try {
    const category = (JSON.parse(body) as { category?: unknown })?.category;
    return typeof category === 'string' ? category : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every call this client makes is idempotent (reads, searches, and property
 * updates that set absolute values), so unlike Twilio sends they can be
 * retried on any transient failure: rate limiting (429), server errors (5xx)
 * and network errors (fetch rejects with a TypeError).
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

  /**
   * Ids of the deals whose `property` equals `value`. Search results come from
   * an index that can lag a few seconds behind writes, which is fine for
   * deals created long before the lookup.
   */
  async searchDealIds(
    property: string,
    value: string,
    limit = 10,
  ): Promise<string[]> {
    const response = await this.request<{ results: HubSpotRecord[] }>(
      'POST',
      `/crm/objects/${this.apiVersion}/${DEALS_OBJECT_TYPE}/search`,
      {
        filterGroups: [
          { filters: [{ propertyName: property, operator: 'EQ', value }] },
        ],
        properties: [property],
        sorts: [],
        limit,
      },
    );
    return response.results.map((deal) => deal.id);
  }

  /** Partial update: only the given properties change. */
  async updateDeal(
    id: string,
    properties: Record<string, string>,
  ): Promise<void> {
    await this.request(
      'PATCH',
      `/crm/objects/${this.apiVersion}/${DEALS_OBJECT_TYPE}/${encodeURIComponent(id)}`,
      { properties },
    );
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
            `HubSpot ${method} ${path} failed (attempt ${attempt}): ${describeError(error)}. Retrying in ${delayMs}ms`,
          ),
      },
    );
  }
}
