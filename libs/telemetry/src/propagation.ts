import {
  ROOT_CONTEXT,
  context,
  propagation,
  type Context,
  type TextMapGetter,
} from '@opentelemetry/api';

/**
 * A trace context as W3C Trace Context headers: `traceparent`, and
 * `tracestate` when there is one. It travels with a message, in its outbox
 * row and then in its AMQP headers, so whoever handles the message continues
 * the trace of whoever sent it.
 */
export type TraceHeaders = Record<string, string>;

/**
 * The trace of `ctx` (by default, the current one) as headers, or undefined
 * outside a trace or with telemetry off.
 */
export function traceHeadersOf(
  ctx: Context = context.active(),
): TraceHeaders | undefined {
  const headers: TraceHeaders = {};
  propagation.inject(ctx, headers);
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/**
 * The trace context that `headers` carry, to continue it; the root context,
 * to start a trace, when they carry none.
 */
export function contextFromHeaders(
  headers: Record<string, unknown> | null | undefined,
): Context {
  return propagation.extract(ROOT_CONTEXT, headers ?? {}, stringHeaders);
}

/** Reads string values only: AMQP headers can hold other types. */
const stringHeaders: TextMapGetter<Record<string, unknown>> = {
  keys: (headers) => Object.keys(headers),
  get: (headers, key) =>
    typeof headers[key] === 'string' ? headers[key] : undefined,
};
