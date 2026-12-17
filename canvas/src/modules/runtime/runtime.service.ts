import {Inject, Injectable} from '@nestjs/common';
import {ConfigService} from '../../config/config.service.js';
import {ConcurrencyGate} from './concurrency.js';
import {type CandidateResult, computeCandidate} from './engine/candidate.js';

export const MAX_RUNTIME_MESSAGE_BYTES = 16 * 1024 * 1024;

export type RuntimeAction = 'initialize' | 'prepare' | 'rename' | 'commands';

@Injectable()
export class RuntimeService {
  private readonly gate: ConcurrencyGate;

  constructor(@Inject(ConfigService) config: ConfigService) {
    this.gate = new ConcurrencyGate(config.maxConcurrent);
  }

  tryAcquire(): (() => void) | null {
    return this.gate.tryAcquire();
  }

  acquire(timeoutMs?: number): Promise<(() => void) | null> {
    return this.gate.acquire(timeoutMs);
  }

  compute(
    action: RuntimeAction,
    input: unknown,
    binaryUpdate?: Uint8Array,
  ): Promise<CandidateResult> {
    return computeCandidate(action, input, binaryUpdate);
  }
}
