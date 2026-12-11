import type { IncomingMessage } from 'node:http';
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

/** Replaces a request's query string in its span: it could carry anything. */
export function redactQueryString(
  request: Pick<IncomingMessage, 'url'>,
): Record<string, string> {
  return request.url?.includes('?') ? { 'url.query': 'REDACTED' } : {};
}

/**
 * What the Node services trace, picked one by one instead of the whole
 * auto-instrumentations bundle: each entry below is something these
 * services do.
 *
 * Queries and outgoing calls are traced only inside a trace: a request's,
 * or a RabbitMQ message's (MessageTracingInterceptor). Background work, such
 * as the outbox relay polling every 500 ms, would otherwise start a trace
 * of its own each time.
 */
export function instrumentations(): Instrumentation[] {
  return [
    // The webhooks and API calls the services receive, and the calls they
    // make with node:http (Twilio's client).
    new HttpInstrumentation({
      requireParentforOutgoingSpans: true,
      startIncomingSpanHook: redactQueryString,
    }),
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
    // never the parameter values: those carry patients' data. A failed
    // query's span keeps PostgreSQL's error message, which can quote a
    // malformed value; the values that can fail to parse here (ids, dates,
    // tokens) are not patients' data, and text columns never fail to parse.
    new PgInstrumentation({
      requireParentSpan: true,
      enhancedDatabaseReporting: false,
    }),
    // fetch: the LLM providers and HubSpot.
    new UndiciInstrumentation({ requireParentforSpans: true }),
  ];
}
