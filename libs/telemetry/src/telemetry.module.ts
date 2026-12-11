import { Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { describeError } from '@app/shared/helpers';
import { shutdownTelemetry } from './telemetry';

/**
 * Flushes the last spans and metrics on shutdown (SIGTERM, with
 * enableShutdownHooks). Nest calls this once the HTTP and RabbitMQ servers
 * are closed and every module has stopped, so nothing traced comes after.
 */
@Module({})
export class TelemetryModule implements OnApplicationShutdown {
  private readonly logger = new Logger(TelemetryModule.name);

  async onApplicationShutdown(): Promise<void> {
    try {
      await shutdownTelemetry();
    } catch (error) {
      // The dashboard is down or slow: shutdown goes on without it.
      this.logger.warn(
        `The last telemetry was not exported (${describeError(error)})`,
      );
    }
  }
}
