import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

const root = join(__dirname, '..', '..', '..');

describe('startup', () => {
  it.each(['chatbot-core', 'event-worker', 'message-worker'])(
    '%s loads its instrumentation before anything else',
    (app) => {
      const main = readFileSync(
        join(root, 'apps', app, 'src', 'main.ts'),
        'utf8',
      );
      const firstImport = main.match(/^import .*$/m)?.[0];

      expect(firstImport).toBe("import './instrumentation';");
    },
  );

  describe('a Nest app, with telemetry started first', () => {
    let collector: Server;
    let spans: { name: string; attributes: Record<string, unknown> }[];

    beforeAll(async () => {
      // A minimal OTLP/HTTP endpoint that keeps the spans it receives
      spans = [];
      collector = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
          if (request.url === '/v1/traces') {
            spans.push(...exportedSpans(JSON.parse(body)));
          }
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{}');
        });
      });
      await new Promise<void>((resolve) =>
        collector.listen(0, '127.0.0.1', resolve),
      );
    });
    afterAll(() => new Promise((resolve) => collector.close(resolve)));

    it('names its server spans after the route, and redacts the query string', async () => {
      const { port } = collector.address() as AddressInfo;
      // Outside Jest: its module system bypasses the hooks being tested.
      await promisify(execFile)(
        process.execPath,
        [
          '-r',
          'ts-node/register/transpile-only',
          '-r',
          'tsconfig-paths/register',
          join(root, 'libs/telemetry/test/route-app.main.fixture.ts'),
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            NODE_OPTIONS: '',
            OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
            OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
            OTEL_METRICS_EXPORTER: 'none',
            OTEL_LOGS_EXPORTER: 'none',
          },
          timeout: 30_000,
        },
      );

      // Without the express loader hook, the span is plain "GET".
      expect(spans).toContainEqual({
        name: 'GET /items/:id',
        attributes: expect.objectContaining({
          'http.route': '/items/:id',
          'url.query': 'REDACTED',
        }),
      });
    }, 40_000);
  });
});

/** The spans of an OTLP/JSON export, with plain attribute values */
function exportedSpans(body: any) {
  return body.resourceSpans.flatMap((resource: any) =>
    resource.scopeSpans.flatMap((scope: any) =>
      scope.spans.map((span: any) => ({
        name: span.name,
        attributes: Object.fromEntries(
          span.attributes.map((attribute: any) => [
            attribute.key,
            Object.values(attribute.value)[0],
          ]),
        ),
      })),
    ),
  );
}
