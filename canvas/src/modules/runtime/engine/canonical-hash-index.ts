import {createHash, type Hash} from 'node:crypto';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';
import {canonicalJson} from '../../../document/canonical.js';

export const HASH_BLOCK_SIZE = 32;
const BLOCKS_PER_PREFIX = 16;

const invalidCheckpoint = () =>
  new RuntimeError('INVALID_POSITION_CHECKPOINT', true);

/**
 * Chunked prefix SHA-256 index over a canonicalized node array.
 * Only invalidated blocks and subsequent prefix hashes are recomputed on edits.
 */
export class CanonicalHashIndex {
  private readonly prefixes: Hash[];
  private readonly suffix: string;
  private readonly blocks: Buffer[] = [];
  private readonly encoded: string[];

  constructor(
    nodes: readonly Record<string, unknown>[],
    emptyCanonicalEnvelope: string,
  ) {
    this.encoded = nodes.map(canonicalJson);
    const marker = '"nodes":[]';
    const start = emptyCanonicalEnvelope.indexOf(marker);
    if (start < 0 || start !== emptyCanonicalEnvelope.lastIndexOf(marker)) {
      throw invalidCheckpoint();
    }
    const offset = start + marker.length - 1;
    this.prefixes = [
      createHash('sha256').update(emptyCanonicalEnvelope.slice(0, offset)),
    ];
    this.suffix = emptyCanonicalEnvelope.slice(offset);
    for (let i = 0; i < nodes.length; i += HASH_BLOCK_SIZE) this.rebuild(i);
  }

  setEncoded(index: number, value: string): void {
    this.encoded[index] = value;
  }

  rebuild(index: number): void {
    const start = index - (index % HASH_BLOCK_SIZE);
    const keep = Math.floor(start / HASH_BLOCK_SIZE / BLOCKS_PER_PREFIX) + 1;
    if (this.prefixes.length > keep) this.prefixes.length = keep;
    this.blocks[start / HASH_BLOCK_SIZE] = Buffer.from(
      (start ? ',' : '') +
        this.encoded.slice(start, start + HASH_BLOCK_SIZE).join(','),
    );
  }

  hash(): string {
    const last = this.prefixes.length - 1;
    const hash = this.prefixes[last]!.copy();
    for (let i = last * BLOCKS_PER_PREFIX; i < this.blocks.length; i++) {
      hash.update(this.blocks[i]!);
      if ((i + 1) % BLOCKS_PER_PREFIX === 0) this.prefixes.push(hash.copy());
    }
    return hash.update(this.suffix).digest('hex');
  }
}
