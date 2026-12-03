import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { AgentDatabase } from './schema.js';

export interface DatabaseBundle {
  pool: Pool;
  db: Kysely<AgentDatabase>;
  close(): Promise<void>;
}

export function createDatabaseBundle(
  connectionString: string,
  maxConnections: number,
): DatabaseBundle {
  const pool = new Pool({
    connectionString,
    max: maxConnections,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
  });

  const db = new Kysely<AgentDatabase>({
    dialect: new PostgresDialect({ pool }),
  });

  return {
    pool,
    db,
    async close(): Promise<void> {
      await db.destroy();
    },
  };
}
