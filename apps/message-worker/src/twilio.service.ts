import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Twilio } from 'twilio';
import {
  describeError,
  parseNonNegativeNumber,
  retryWithBackoff,
} from '@app/shared/helpers';

/**
 * Twilio has no idempotency key for creating messages, so a retry is only
 * safe when we know the first attempt was NOT processed. Otherwise the
 * patient could receive the same WhatsApp twice.
 *
 * - 429 Too Many Requests and 503 Service Unavailable: request rejected.
 * - Connection never established (DNS failure, connection refused).
 *
 * Errors with an unknown outcome (500, 502, 504, timeouts, connection reset
 * mid-request) and client errors (invalid number, unverified sender) are
 * not retried.
 */
const RETRYABLE_HTTP_STATUS = new Set([429, 503]);
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

export function isRetryableTwilioError(error: unknown): boolean {
  const { status, code } = (error ?? {}) as {
    status?: number;
    code?: unknown;
  };

  if (typeof status === 'number') {
    return RETRYABLE_HTTP_STATUS.has(status);
  }

  return typeof code === 'string' && RETRYABLE_NETWORK_CODES.has(code);
}

@Injectable()
export class TwilioService {
  private readonly logger = new Logger(TwilioService.name);
  private readonly client: Twilio;

  constructor(private readonly configService: ConfigService) {
    const accountSid =
      this.configService.getOrThrow<string>('TWILIO_ACCOUNT_SID');
    const authToken =
      this.configService.getOrThrow<string>('TWILIO_AUTH_TOKEN');
    this.client = new Twilio(accountSid, authToken);
  }

  async sendWhatsappMessage(to: string, body: string): Promise<string> {
    const from =
      'whatsapp:' + this.configService.get<string>('TWILIO_PHONE_NUMBER');
    // Where Twilio reports the delivery status (POST /messages/status).
    // Unset, as in local runs without a public URL, nothing is reported.
    const statusCallback = this.configService.get<string>(
      'TWILIO_STATUS_CALLBACK_URL',
    );

    const message = await retryWithBackoff(
      () =>
        this.client.messages.create({
          from,
          to: 'whatsapp:' + to,
          body,
          ...(statusCallback && { statusCallback }),
        }),
      {
        retries: this.numberFromConfig('TWILIO_MAX_RETRIES', 3),
        baseDelayMs: this.numberFromConfig('TWILIO_RETRY_BASE_DELAY_MS', 500),
        maxDelayMs: this.numberFromConfig('TWILIO_RETRY_MAX_DELAY_MS', 8_000),
        shouldRetry: isRetryableTwilioError,
        onRetry: (error, attempt, delayMs) =>
          this.logger.warn(
            `Twilio send failed (attempt ${attempt}): ${describeError(error)}. Retrying in ${delayMs}ms`,
          ),
      },
    );

    return message.sid;
  }

  private numberFromConfig(key: string, fallback: number): number {
    return parseNonNegativeNumber(this.configService.get(key), fallback);
  }
}
