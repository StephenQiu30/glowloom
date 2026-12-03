import { defineConfig } from 'prisma/config';

/**
 * Prisma 7 configuration for the standalone Agent service.
 *
 * DDL is strictly owned by `backend/db/schema.sql`. Do NOT run `prisma migrate`
 * or `prisma db push`; `prisma/schema.prisma` is a type-mirror for generating
 * the pure-ESM Prisma Client used with `@prisma/adapter-pg`.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
});
