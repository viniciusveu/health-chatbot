/*
 * Starts telemetry, then a Nest app, the way the apps do (instrumentation.ts
 * first), serves one request and exits. Run by startup.spec.ts in a process
 * of its own, outside Jest's module system, so the real hooks apply.
 */
import { shutdownTelemetry, startTelemetry } from '../src/telemetry';

startTelemetry('route-test');

async function main(): Promise<void> {
  // Loaded only now, as in the apps' bundles
  const { NestFactory } = await import('@nestjs/core');
  const { RouteAppModule } = await import('./route-app.fixture');

  const app = await NestFactory.create(RouteAppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const response = await fetch(`${await app.getUrl()}/items/42?phone=1`);
  if (!response.ok) {
    throw new Error(`The request failed with ${response.status}`);
  }
  await app.close();
  await shutdownTelemetry();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
