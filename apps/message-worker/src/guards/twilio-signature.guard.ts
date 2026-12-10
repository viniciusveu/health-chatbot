import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { validateRequest } from 'twilio';

/**
 * Rejects any request to the Twilio webhook that was not signed by Twilio.
 *
 * Twilio signs every webhook with HMAC-SHA1 over the public URL plus the
 * POST params, using the account auth token, and sends the result in the
 * X-Twilio-Signature header.
 * See https://www.twilio.com/docs/usage/webhooks/webhooks-security
 */
@Injectable()
export class TwilioSignatureGuard implements CanActivate {
  private readonly logger = new Logger(TwilioSignatureGuard.name);

  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const signature = request.header('x-twilio-signature');

    if (!signature) {
      this.logger.warn('Rejected webhook without X-Twilio-Signature header');
      throw new ForbiddenException('Missing Twilio signature');
    }

    const authToken =
      this.configService.getOrThrow<string>('TWILIO_AUTH_TOKEN');
    const url = this.resolvePublicUrl(request);

    if (!validateRequest(authToken, signature, url, request.body ?? {})) {
      // Scheme and host help to spot a proxy mismatch; a query string can
      // carry tokens.
      this.logger.warn(
        `Rejected webhook with invalid signature for ${url.split('?')[0]}`,
      );
      throw new ForbiddenException('Invalid Twilio signature');
    }

    return true;
  }

  /**
   * Twilio signs the exact URL configured in its console. Behind a reverse
   * proxy, load balancer or tunnel (ngrok) the URL the app sees is different,
   * so TWILIO_WEBHOOK_URL can pin the public URL explicitly.
   */
  private resolvePublicUrl(request: Request): string {
    const configuredUrl = this.configService.get<string>('TWILIO_WEBHOOK_URL');
    if (configuredUrl) {
      return configuredUrl;
    }

    return `${request.protocol}://${request.get('host')}${request.originalUrl}`;
  }
}
