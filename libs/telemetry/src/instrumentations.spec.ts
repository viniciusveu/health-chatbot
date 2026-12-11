import type { Instrumentation } from '@opentelemetry/instrumentation';
import { ExpressLayerType } from '@opentelemetry/instrumentation-express';
import { instrumentations, redactQueryString } from './instrumentations';

describe('instrumentations', () => {
  let all: Instrumentation[];
  const config = (name: string) =>
    all
      .find((instrumentation) => instrumentation.instrumentationName === name)
      ?.getConfig() as Record<string, unknown>;

  beforeAll(() => {
    all = instrumentations();
  });
  // An instrumentation is enabled as it is built.
  afterAll(() => all.forEach((instrumentation) => instrumentation.disable()));

  it('never records query parameters, which carry patients’ data', () => {
    expect(config('@opentelemetry/instrumentation-pg')).toMatchObject({
      enhancedDatabaseReporting: false,
    });
  });

  it('traces queries and outgoing calls only inside a trace, so polling starts none', () => {
    expect(config('@opentelemetry/instrumentation-pg')).toMatchObject({
      requireParentSpan: true,
    });
    expect(config('@opentelemetry/instrumentation-http')).toMatchObject({
      requireParentforOutgoingSpans: true,
    });
    expect(config('@opentelemetry/instrumentation-undici')).toMatchObject({
      requireParentforSpans: true,
    });
  });

  it('uses express only to name server spans after their route', () => {
    expect(
      config('@opentelemetry/instrumentation-express').ignoreLayersType,
    ).toEqual(
      expect.arrayContaining([
        ExpressLayerType.MIDDLEWARE,
        ExpressLayerType.ROUTER,
        ExpressLayerType.REQUEST_HANDLER,
      ]),
    );
  });

  it('redacts query strings of incoming requests', () => {
    expect(config('@opentelemetry/instrumentation-http')).toMatchObject({
      startIncomingSpanHook: redactQueryString,
    });
    expect(redactQueryString({ url: '/messages/webhook?From=x' })).toEqual({
      'url.query': 'REDACTED',
    });
    expect(redactQueryString({ url: '/messages/webhook' })).toEqual({});
  });
});
