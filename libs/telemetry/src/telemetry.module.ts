import { Module, OnApplicationShutdown } from '@nestjs/common';
import { shutdownTelemetry } from './telemetry';

/**
 * Flushes the last spans on shutdown (SIGTERM, with enableShutdownHooks).
 * Nest calls this after every module has stopped, so the spans of the
 * outbox relay's last pass go out too.
 */
@Module({})
export class TelemetryModule implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await shutdownTelemetry();
  }
}
