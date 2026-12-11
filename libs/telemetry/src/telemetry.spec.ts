import { ExpressLayerType } from '@opentelemetry/instrumentation-express';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import {
  startNodeSdk,
  type StartSdkFromEnvOptions,
} from '@opentelemetry/sdk-node';
import { register } from 'import-in-the-middle/register-hooks.mjs';
import { instrumentations } from './instrumentations';
import { shutdownTelemetry, startTelemetry } from './telemetry';

jest.mock('@opentelemetry/sdk-node', () => ({
  startNodeSdk: jest.fn(() => ({
    shutdown: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('import-in-the-middle/register-hooks.mjs', () => ({
  register: jest.fn(),
}));

const endpoint = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318' };

describe('startTelemetry', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => shutdownTelemetry());

  it('starts nothing without an OTLP endpoint', () => {
    expect(startTelemetry('event-worker', {})).toBe(false);

    expect(register).not.toHaveBeenCalled();
    expect(startNodeSdk).not.toHaveBeenCalled();
  });

  it('starts the SDK, with the service name as a default the environment can override', () => {
    expect(startTelemetry('event-worker', endpoint)).toBe(true);

    const options = jest.mocked(startNodeSdk).mock
      .calls[0][0] as StartSdkFromEnvOptions;
    // A base resource, not resourceAttributes: those would take precedence
    // over OTEL_SERVICE_NAME.
    expect(options.resourceAttributes).toBeUndefined();
    expect(options.baseResource.attributes['service.name']).toBe(
      'event-worker',
    );
    expect(options.instrumentations).toHaveLength(instrumentations().length);
  });

  it('hooks the ES module loader for express only', () => {
    startTelemetry('event-worker', endpoint);

    expect(register).toHaveBeenCalledWith({ include: ['express'] });
  });

  it('starts once, and flushes once on shutdown', async () => {
    startTelemetry('event-worker', endpoint);
    expect(startTelemetry('event-worker', endpoint)).toBe(false);

    const sdk = jest.mocked(startNodeSdk).mock.results[0].value;
    await shutdownTelemetry();
    await shutdownTelemetry();

    expect(startNodeSdk).toHaveBeenCalledTimes(1);
    expect(sdk.shutdown).toHaveBeenCalledTimes(1);
  });
});

describe('instrumentations', () => {
  let all: Instrumentation[];
  const config = (name: string) =>
    all
      .find((instrumentation) => instrumentation.instrumentationName === name)
      ?.getConfig() as Record<string, unknown>;

  beforeAll(() => {
    all = instrumentations();
  });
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
});
