import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {MemoryStorage, type Storage} from '@earendil-works/pi-durable';
import {openNodeSqliteStorage} from '@earendil-works/pi-durable/storage/sqlite/node';

export type HarnessStorageConfig =
  | {kind: 'memory'}
  | {kind: 'sqlite'; path: string}
  | {kind: 'custom'; storage: Storage};

/**
 * Opens the durable `Storage` backend for the official Pi Durable `Harness`.
 * - `memory`: zero-I/O in-memory backend for ephemeral runs & tests.
 * - `sqlite`: Node 24 native `node:sqlite` WAL backend (auto-creates parent
 *   directories) for single-writer sticky-session production pods.
 * - `custom`: pluggable 13-method `Storage` implementation (e.g. a future
 *   multi-instance PostgreSQL backend passing `registerStorageConformance()`).
 */
export async function openHarnessStorage(
  config: HarnessStorageConfig,
): Promise<Storage> {
  if (config.kind === 'custom') {
    return config.storage;
  }
  if (config.kind === 'sqlite') {
    await mkdir(path.dirname(config.path), {recursive: true});
    return openNodeSqliteStorage(config.path);
  }
  return new MemoryStorage();
}
