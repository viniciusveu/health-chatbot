import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Prisma CLI settings (generate, db push, db seed). Prisma 7 no longer loads
 * .env by itself, hence dotenv above. DATABASE_URL is read directly rather
 * than through Prisma's env(), which throws when it is unset: `prisma
 * generate` needs no database, and CI and the Docker builds run it without
 * one.
 */
export default defineConfig({
  schema: 'libs/database/prisma/schema.prisma',
  migrations: {
    seed: 'ts-node --transpile-only libs/database/prisma/seed.ts',
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
