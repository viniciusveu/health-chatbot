import { Logger } from '@nestjs/common';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  startNodeSdk,
  type StartSdkFromEnvOptions,
} from '@opentelemetry/sdk-node';
import {
  register,
  supportsSyncHooks,
} from 'import-in-the-middle/register-hooks.mjs';
import {
  TELEMETRY_SHUTDOWN_TIMEOUT_MS,
  shutdownTelemetry,
  startTelemetry,
} from './telemetry';
import { TelemetryModule } from './telemetry.module';

jest.mock('@opentelemetry/sdk-node', () => ({
  startNodeSdk: jest.fn(() => ({
    shutdown: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('import-in-the-middle/register-hooks.mjs', () => ({
  register: jest.fn(),
  supportsSyncHooks: jest.fn(() => true),
}));
// Real instrumentations would patch modules in this worker.
jest.mock('./instrumentations', () => ({
  ESM_INSTRUMENTED_MODULES: ['express'],
  instrumentations: jest.fn(() => []),
}));

const endpoint = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318' };
const lastSdk = () =>
  jest.mocked(startNodeSdk).mock.results.at(-1).value as {
    shutdown: jest.Mock;
  };

describe('startTelemetry', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => shutdownTelemetry());

  it('starts nothing without an OTLP endpoint', () => {
    expect(startTelemetry('event-worker', {})).toBe(false);

    expect(register).not.toHaveBeenCalled();
    expect(startNodeSdk).not.toHaveBeenCalled();
  });

  it('starts nothing with OTEL_SDK_DISABLED=true', () => {
    expect(
      startTelemetry('event-worker', {
        ...endpoint,
        OTEL_SDK_DISABLED: 'TRUE',
      }),
    ).toBe(false);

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
  });

  it('propagates the W3C trace context only, without baggage', () => {
    startTelemetry('event-worker', endpoint);

    const options = jest.mocked(startNodeSdk).mock
      .calls[0][0] as StartSdkFromEnvOptions;
    expect(options.propagators).toEqual([
      expect.any(W3CTraceContextPropagator),
    ]);
  });

  it('hooks the ES module loader for express only', () => {
    startTelemetry('event-worker', endpoint);

    expect(register).toHaveBeenCalledWith({ include: ['express'] });
  });

  it('still starts, with a warning, on a Node.js without synchronous loader hooks', () => {
    jest.mocked(supportsSyncHooks).mockReturnValueOnce(false);
    const warning = jest
      .spyOn(process, 'emitWarning')
      .mockImplementation(() => {});

    expect(startTelemetry('event-worker', endpoint)).toBe(true);

    expect(register).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('express'));
    warning.mockRestore();
  });

  it('starts once, and flushes once on shutdown', async () => {
    startTelemetry('event-worker', endpoint);
    expect(startTelemetry('event-worker', endpoint)).toBe(false);

    await shutdownTelemetry();
    await shutdownTelemetry();

    expect(startNodeSdk).toHaveBeenCalledTimes(1);
    expect(lastSdk().shutdown).toHaveBeenCalledTimes(1);
  });
});

describe('shutdownTelemetry', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.useRealTimers());

  it('gives up on an export that hangs, so the process can exit', async () => {
    jest.useFakeTimers();
    startTelemetry('event-worker', endpoint);
    lastSdk().shutdown.mockReturnValue(new Promise(() => {}));

    const shutdown = shutdownTelemetry();
    const rejected = expect(shutdown).rejects.toThrow(
      `Timed out after ${TELEMETRY_SHUTDOWN_TIMEOUT_MS} ms`,
    );
    await jest.advanceTimersByTimeAsync(TELEMETRY_SHUTDOWN_TIMEOUT_MS);
    await rejected;
  });

  it('lets TelemetryModule log a failed export instead of failing shutdown', async () => {
    startTelemetry('event-worker', endpoint);
    lastSdk().shutdown.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:4318'), {
        code: 'ECONNREFUSED',
      }),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    await expect(
      new TelemetryModule().onApplicationShutdown(),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('The last telemetry was not exported'),
    );
    warn.mockRestore();
  });
});
