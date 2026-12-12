import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { createPrismaAdapter } from '../src/prisma-adapter';
import type { PrismaService } from '../src/prisma.service';

/**
 * The whole schema as SQL, generated from schema.prisma by
 * `npm run reporting:schema` (CI fails when it is stale). The reporting
 * service's tests create their database from it too.
 */
const SCHEMA_SQL = join(
  __dirname,
  '../../../apps/reporting/tests/Reporting.Api.Tests/Infrastructure/prisma-schema.sql',
);

export interface TestDatabase {
  prisma: PrismaService;
  drop(): Promise<void>;
}

/**
 * A new database with the current schema, on the server TEST_DATABASE_URL
 * points to (the user needs CREATEDB), dropped by `drop`. Its time zone is
 * not UTC, so a query that depends on the session's time zone fails.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const serverUrl = process.env.TEST_DATABASE_URL;
  if (!serverUrl) {
    throw new Error(
      'TEST_DATABASE_URL is not set: the integration tests need a Postgres server to create a database in.',
    );
  }
  const name = `chatbot_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await withClient(serverUrl, async (client) => {
    await client.query(`CREATE DATABASE ${name}`);
    await client.query(
      `ALTER DATABASE ${name} SET timezone TO 'America/Sao_Paulo'`,
    );
  });

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  await withClient(url.toString(), (client) =>
    client.query(readFileSync(SCHEMA_SQL, 'utf8')),
  );

  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(url.toString()),
  });
  return {
    prisma: prisma as unknown as PrismaService,
    drop: async () => {
      await prisma.$disconnect();
      await withClient(serverUrl, (client) =>
        client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
      );
    },
  };
}

async function withClient<T>(
  url: string,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
