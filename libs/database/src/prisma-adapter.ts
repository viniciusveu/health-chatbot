import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Prisma 7 reaches Postgres through the pg driver, configured from
 * DATABASE_URL. Three differences from Prisma 6 are handled here:
 * - An unset DATABASE_URL fails with a clear message. pg would otherwise
 *   fall back to localhost and the PG* variables, and reach some other
 *   database.
 * - Prisma's `?schema=` parameter still selects the schema; pg ignores it.
 *   (`connection_limit` and `pool_timeout` are not read either: the pool
 *   uses pg's defaults.)
 * - A 5 s connect timeout, as in Prisma 6; pg has none by default.
 */
export function createPrismaAdapter(
  url: string | undefined = process.env.DATABASE_URL,
): PrismaPg {
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set: Prisma needs it to reach Postgres.',
    );
  }
  const schema = new URL(url).searchParams.get('schema') ?? undefined;
  return new PrismaPg(
    { connectionString: url, connectionTimeoutMillis: 5_000 },
    { schema },
  );
}
