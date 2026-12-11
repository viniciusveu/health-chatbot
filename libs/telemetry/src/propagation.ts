import {
  ROOT_CONTEXT,
  context,
  propagation,
  trace,
  type Context,
  type TextMapGetter,
} from '@opentelemetry/api';

/**
 * A trace context as W3C Trace Context headers: `traceparent`, and
 * `tracestate` when there is one. It travels with a message, in its outbox
 * row and then in its AMQP headers, so whoever handles the message continues
 * the trace of whoever sent it.
 *
 * Only the trace context, never W3C baggage: baggage is free text a caller
 * chooses, which could carry a patient's data into the outbox table and on to
 * every service. startTelemetry propagates no baggage either.
 */
export type TraceHeaders = Record<string, string>;

/**
 * The trace of `ctx` (by default, the current one) as headers, or undefined
 * outside a trace or with telemetry off.
 */
export function traceHeadersOf(
  ctx: Context = context.active(),
): TraceHeaders | undefined {
  const spanContext = trace.getSpanContext(ctx);
  if (!spanContext) {
    return undefined;
  }
  const headers: TraceHeaders = {};
  propagation.inject(trace.setSpanContext(ROOT_CONTEXT, spanContext), headers);
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/**
 * The trace context that `headers` carry, to continue it; the root context,
 * to start a trace, when they carry none. Anything else they carry, such as
 * baggage, is left out.
 */
export function contextFromHeaders(
  headers: Record<string, unknown> | null | undefined,
): Context {
  const spanContext = trace.getSpanContext(
    propagation.extract(ROOT_CONTEXT, headers ?? {}, stringHeaders),
  );
  return spanContext
    ? trace.setSpanContext(ROOT_CONTEXT, spanContext)
    : ROOT_CONTEXT;
}

/** Reads string values only: AMQP headers can hold other types. */
const stringHeaders: TextMapGetter<Record<string, unknown>> = {
  keys: (headers) => Object.keys(headers),
  get: (headers, key) =>
    typeof headers[key] === 'string' ? headers[key] : undefined,
};
