/*
 * OpenTelemetry, started before anything else: main.ts imports this file
 * first. Each instrumentation patches its module (http, express, pg) as the
 * module loads, so it must be in place before Nest and Prisma load them.
 * Here and not in main.ts itself, whose imports would all run first.
 *
 * It starts only when OTEL_EXPORTER_OTLP_ENDPOINT is set, in the process
 * environment: .env files are read later, by ConfigModule.
 */
import { startTelemetry } from '@app/telemetry/telemetry';

startTelemetry('message-worker');
