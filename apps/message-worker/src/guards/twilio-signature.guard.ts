import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { validateRequest } from 'twilio';

const SIGNED_URL_SETTING = 'twilio:signed-url-setting';

/**
 * Names the setting that holds the public URL Twilio signs for this route,
 * when it is not TWILIO_WEBHOOK_URL (the incoming messages webhook).
 */
export const TwilioSignedUrl = (setting: string) =>
  SetMetadata(SIGNED_URL_SETTING, setting);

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

  constructor(
    private readonly configService: ConfigService,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const signature = request.header('x-twilio-signature');

    if (!signature) {
      this.logger.warn('Rejected webhook without X-Twilio-Signature header');
      throw new ForbiddenException('Missing Twilio signature');
    }

    const authToken =
      this.configService.getOrThrow<string>('TWILIO_AUTH_TOKEN');
    const url = this.resolvePublicUrl(context, request);
    if (!url) {
      this.logger.warn(
        `Rejected webhook to ${request.path}: its public URL setting is not set`,
      );
      throw new ForbiddenException('Twilio webhook not configured');
    }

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
   * Twilio signs the exact URL configured in its console (or passed as a
   * message's statusCallback). Behind a reverse proxy, load balancer or
   * tunnel (ngrok) the URL the app sees is different, so TWILIO_WEBHOOK_URL
   * can pin the public URL explicitly; without it, the URL is rebuilt from
   * the request.
   *
   * A route that names its own setting (TwilioSignedUrl) has no fallback:
   * Twilio only posts there when the setting is set, so with it unset the
   * route accepts nothing. Twilio leaves the fragment (connection overrides
   * such as #rc=3) out of the signature, and so does this.
   */
  private resolvePublicUrl(
    context: ExecutionContext,
    request: Request,
  ): string | undefined {
    const routeSetting = this.reflector.get<string | undefined>(
      SIGNED_URL_SETTING,
      context.getHandler(),
    );
    const configuredUrl = this.configService.get<string>(
      routeSetting ?? 'TWILIO_WEBHOOK_URL',
    );
    if (configuredUrl) {
      return configuredUrl.split('#')[0];
    }
    if (routeSetting) {
      return undefined;
    }

    return `${request.protocol}://${request.get('host')}${request.originalUrl}`;
  }
}
