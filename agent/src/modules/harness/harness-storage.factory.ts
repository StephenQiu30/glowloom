import {MemoryStorage, type Storage} from '@earendil-works/pi-durable';

export type HarnessStorageConfig =
  | {kind: 'memory'}
  | {kind: 'custom'; storage: Storage}
  | {kind: 'factory'; open: () => Promise<Storage>};

/**
 * Opens the durable `Storage` backend for the official Pi Durable `Harness`.
 * - `factory`: production PostgreSQL + Prisma 7 backend (`PrismaHarnessStorage`)
 *   partitioned by session ID, passing `registerStorageConformance()`.
 * - `custom`: pre-opened `Storage` implementation.
 * - `memory`: zero-I/O in-memory backend for unit tests only.
 */
export async function openHarnessStorage(
  config: HarnessStorageConfig,
): Promise<Storage> {
  if (config.kind === 'custom') {
    return config.storage;
  }
  if (config.kind === 'factory') {
    return config.open();
  }
  return new MemoryStorage();
}
