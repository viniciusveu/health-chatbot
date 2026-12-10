import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { describeError } from '@app/shared/helpers';

/**
 * Logs what reached the service and how long it took, never the content.
 * Bodies and payloads carry credentials (POST /auth/login), issued tokens,
 * and patients' phone numbers and messages, which can include health data.
 * To trace one message, use its event id; MessageLog has the details.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Traffic');

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const label = describe(context);
    const startedAt = Date.now();
    const elapsed = () => `${Date.now() - startedAt} ms`;

    return next.handle().pipe(
      tap({
        next: () => this.logger.log(`${label} handled in ${elapsed()}`),
        error: (error: unknown) =>
          this.logger.warn(
            `${label} failed in ${elapsed()}: ${describeError(error)}`,
          ),
      }),
    );
  }
}

function describe(context: ExecutionContext): string {
  if (context.getType() === 'http') {
    const request = context.switchToHttp().getRequest();
    // The path only: a query string can carry tokens.
    return `HTTP ${request.method} ${request.path ?? request.url?.split('?')[0]}`;
  }

  if (context.getType() === 'rpc') {
    const rpc = context.switchToRpc();
    const eventId = rpc.getData()?.eventId;
    const pattern = rpc.getContext().getPattern();
    return eventId === undefined
      ? `RMQ ${pattern}`
      : `RMQ ${pattern} (event ${eventId})`;
  }

  return context.getType();
}
