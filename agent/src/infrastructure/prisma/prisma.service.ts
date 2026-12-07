import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../../generated/prisma/client.js';

export interface PrismaDatabaseBundle {
  pool: Pool;
  db: PrismaClient;
  close(): Promise<void>;
}

/**
 * Creates a Prisma 7 client backed by `@prisma/adapter-pg` and `pg.Pool`.
 * Zero runtime DDL; table schema is strictly owned by `backend/db/schema.sql`.
 */
export function createPrismaDatabaseBundle(
  connectionString: string,
  maxConnections: number,
): PrismaDatabaseBundle {
  const pool = new Pool({
    connectionString,
    // Prisma serializes UTC timestamps without an offset. Keep leases aligned
    // with clock_timestamp() even on hosts using a local database timezone.
    options: '-c timezone=UTC',
    max: maxConnections,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
  });

  const adapter = new PrismaPg(pool);
  const db = new PrismaClient({ adapter });

  return {
    pool,
    db,
    async close(): Promise<void> {
      await db.$disconnect();
      await pool.end();
    },
  };
}

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly ownsBundle: boolean;

  constructor(
    private readonly bundle: PrismaDatabaseBundle,
    ownsBundle = false,
  ) {
    this.ownsBundle = ownsBundle;
  }

  get client(): PrismaClient {
    return this.bundle.db;
  }

  get pool(): Pool {
    return this.bundle.pool;
  }

  async onModuleInit(): Promise<void> {
    await this.bundle.db.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.ownsBundle) {
      await this.bundle.close();
    }
  }
}

export type DatabaseBundle = PrismaDatabaseBundle;
export const createDatabaseBundle = createPrismaDatabaseBundle;
