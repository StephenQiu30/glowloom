import { Pool } from 'pg';

export function createRuntimePool(
  connectionString: string,
  maxConnections: number,
): Pool {
  return new Pool({
    connectionString,
    // Prisma serializes UTC timestamps without an offset. Keep leases aligned
    // with clock_timestamp() even on hosts using a local database timezone.
    options: '-c timezone=UTC',
    max: maxConnections,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
  });
}

export function createSkillSyncPool(connectionString: string): Pool {
  return new Pool({ connectionString, max: 2 });
}
