import {
  ROOT_CONTEXT,
  TraceFlags,
  context,
  propagation,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import { contextFromHeaders, traceHeadersOf } from './propagation';

const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
const traced = trace.setSpanContext(ROOT_CONTEXT, {
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  spanId: '00f067aa0ba902b7',
  traceFlags: TraceFlags.SAMPLED,
});

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager());
  // Baggage too, as the SDK's default propagators would have it
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [
        new W3CTraceContextPropagator(),
        new W3CBaggagePropagator(),
      ],
    }),
  );
});
afterAll(() => {
  propagation.disable();
  context.disable();
});

const withBaggage = propagation.setBaggage(
  traced,
  propagation.createBaggage({ patient: { value: '5511999990000' } }),
);

describe('traceHeadersOf', () => {
  it('gives the current trace as W3C headers', () => {
    expect(context.with(traced, () => traceHeadersOf())).toEqual({
      traceparent,
    });
  });

  it('gives nothing outside a trace', () => {
    expect(traceHeadersOf()).toBeUndefined();
  });

  it('never passes on baggage, which could carry patients’ data', () => {
    expect(traceHeadersOf(withBaggage)).toEqual({ traceparent });
  });
});

describe('contextFromHeaders', () => {
  it('continues the trace the headers carry', () => {
    const extracted = contextFromHeaders({ traceparent });

    expect(trace.getSpanContext(extracted)).toMatchObject({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      isRemote: true,
    });
  });

  it('leaves out the baggage the headers carry', () => {
    const extracted = contextFromHeaders({
      traceparent,
      baggage: 'patient=5511999990000',
    });

    expect(propagation.getBaggage(extracted)).toBeUndefined();
  });

  it('starts from the root without a trace, or with headers it cannot read', () => {
    expect(contextFromHeaders(undefined)).toBe(ROOT_CONTEXT);
    expect(contextFromHeaders(null)).toBe(ROOT_CONTEXT);
    expect(contextFromHeaders({ traceparent: Buffer.from(traceparent) })).toBe(
      ROOT_CONTEXT,
    );
  });
});
