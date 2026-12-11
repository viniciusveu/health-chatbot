import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  defaultResource,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import { startNodeSdk } from '@opentelemetry/sdk-node';
import {
  register as registerLoaderHooks,
  supportsSyncHooks,
} from 'import-in-the-middle/register-hooks.mjs';
import { ESM_INSTRUMENTED_MODULES, instrumentations } from './instrumentations';

/**
 * How long shutdown waits for the last export. The OTLP exporter retries an
 * unreachable endpoint for up to 10 s, Docker's whole stop grace period, and
 * `nest start --watch` waits for the old process on every restart.
 */
export const TELEMETRY_SHUTDOWN_TIMEOUT_MS = 2_000;

let sdk: ReturnType<typeof startNodeSdk> | undefined;

/**
 * Starts OpenTelemetry in this process: traces and metrics, sent over OTLP to
 * OTEL_EXPORTER_OTLP_ENDPOINT (the Aspire dashboard, in docker-compose.yml).
 * Without that variable, or with OTEL_SDK_DISABLED=true, it starts nothing,
 * and the code that traces through @opentelemetry/api costs next to nothing.
 * Says whether it started.
 *
 * Runs before anything else loads (see each app's instrumentation.ts): an
 * instrumentation patches a module as it loads, so a module loaded earlier
 * is never traced.
 *
 * The rest of the configuration comes from the standard OTEL_* variables
 * (protocol, sampler, resource attributes ...).
 */
export function startTelemetry(
  serviceName: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (
    sdk ||
    !env.OTEL_EXPORTER_OTLP_ENDPOINT ||
    env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true'
  ) {
    return false;
  }

  // Require hooks see what a CommonJS module requires, which covers the
  // build of these apps. They do not see what an ES module imports, so the
  // modules listed get a loader hook too, run in this thread
  // (module.registerHooks; Node 26 deprecates module.register).
  if (supportsSyncHooks()) {
    registerLoaderHooks({ include: ESM_INSTRUMENTED_MODULES });
  } else {
    process.emitWarning(
      `This Node.js has no synchronous loader hooks: ${ESM_INSTRUMENTED_MODULES.join(', ')} will not be traced (server spans lose their route).`,
    );
  }

  sdk = startNodeSdk({
    // The base, so it is only a default: OTEL_SERVICE_NAME, or service.name
    // in OTEL_RESOURCE_ATTRIBUTES, take precedence.
    baseResource: defaultResource().merge(
      resourceFromAttributes({ 'service.name': serviceName }),
    ),
    instrumentations: instrumentations(),
    // The trace context only, without the default W3C baggage: baggage is
    // free text that callers choose, and would travel with every message
    // (see propagation.ts).
    propagators: [new W3CTraceContextPropagator()],
  });
  return true;
}

/**
 * Sends what is still buffered and stops, waiting `timeoutMs` at most. It
 * rejects if the export fails or times out; the telemetry is then lost, but
 * the process can exit. For shutdown (TelemetryModule).
 */
export async function shutdownTelemetry(
  timeoutMs = TELEMETRY_SHUTDOWN_TIMEOUT_MS,
): Promise<void> {
  const running = sdk;
  sdk = undefined;
  if (!running) {
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out after ${timeoutMs} ms`)),
      timeoutMs,
    );
    // Never the reason the process stays up
    timer.unref();
  });
  try {
    await Promise.race([running.shutdown(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
