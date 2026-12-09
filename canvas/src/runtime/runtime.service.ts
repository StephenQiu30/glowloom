import {Inject, Injectable} from '@nestjs/common';
import {computeCandidate} from './candidate.js';
import {ConcurrencyGate} from './concurrency.js';
import {RUNTIME_MAX_CONCURRENT} from './runtime.tokens.js';

export const MAX_RUNTIME_MESSAGE_BYTES = 16 * 1024 * 1024;

export type RuntimeAction = 'initialize' | 'prepare' | 'rename' | 'commands';

@Injectable()
export class RuntimeService {
  private readonly gate: ConcurrencyGate;

  constructor(@Inject(RUNTIME_MAX_CONCURRENT) maxConcurrent: number) {
    this.gate = new ConcurrencyGate(maxConcurrent);
  }

  tryAcquire(): (() => void) | null {
    return this.gate.tryAcquire();
  }

  compute(
    action: RuntimeAction,
    input: unknown,
    binaryUpdate?: Uint8Array,
  ): Promise<unknown> {
    return computeCandidate(action, input, binaryUpdate);
  }
}
