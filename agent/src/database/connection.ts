import {
  createPrismaDatabaseBundle,
  type PrismaDatabaseBundle,
} from '../infrastructure/prisma/prisma.service.js';

export type DatabaseBundle = PrismaDatabaseBundle;

export function createDatabaseBundle(
  connectionString: string,
  maxConnections: number,
): DatabaseBundle {
  return createPrismaDatabaseBundle(connectionString, maxConnections);
}
