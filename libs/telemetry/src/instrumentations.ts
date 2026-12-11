import type { Instrumentation } from '@opentelemetry/instrumentation';
import {
  ExpressInstrumentation,
  ExpressLayerType,
} from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';

/**
 * Modules that instrumentations patch but that an ES module loads with
 * `import`, which require hooks do not see: @nestjs/platform-express (NestJS
 * 12 is ESM) imports express. startTelemetry adds loader hooks for these
 * only.
 */
export const ESM_INSTRUMENTED_MODULES = ['express'];

/**
 * What the Node services trace, picked one by one instead of the whole
 * auto-instrumentations bundle: each entry below is something these
 * services do.
 */
export function instrumentations(): Instrumentation[] {
  return [
    // The webhooks the services receive (HubSpot, Twilio) and the calls made
    // with node:http (Twilio's client). Outgoing calls only inside a trace,
    // so that background work does not start traces of its own.
    new HttpInstrumentation({ requireParentforOutgoingSpans: true }),
    // Names each server span after its route (POST /events/emit). The spans
    // it would add for each middleware and handler say nothing more here.
    new ExpressInstrumentation({
      ignoreLayersType: [
        ExpressLayerType.MIDDLEWARE,
        ExpressLayerType.ROUTER,
        ExpressLayerType.REQUEST_HANDLER,
      ],
    }),
    // Prisma's queries, through its pg driver adapter, with the SQL but
    // never the parameter values: those carry patients' data. Only inside a
    // trace: the outbox relay polls every 500 ms, and each poll would
    // otherwise be a trace of its own.
    new PgInstrumentation({
      requireParentSpan: true,
      enhancedDatabaseReporting: false,
    }),
    // fetch: the LLM providers and HubSpot.
    new UndiciInstrumentation({ requireParentforSpans: true }),
  ];
}
