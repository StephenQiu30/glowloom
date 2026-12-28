import {type PipeTransform} from '@nestjs/common';
import type {ZodType} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';

/**
 * Native NestJS validation pipe backed by Zod v4.
 * Rejects malformed payloads with a normalized 400 `invalid_request` AgentError.
 */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const parsed = this.schema.safeParse(value);
    if (!parsed.success) {
      throw new AgentError(
        'invalid_request',
        parsed.error.issues[0]?.message ?? 'Invalid request payload',
        400,
      );
    }
    return parsed.data;
  }
}
