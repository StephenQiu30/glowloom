import {Injectable} from '@nestjs/common';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {EvalRepository} from '@/modules/evals/eval.repository.js';
import {
  captureAuthoritySchema,
  type CaptureAuthority,
} from '@/modules/evals/eval-case.helper.js';
import type {EvalCaseRecord} from '@/modules/evals/eval.types.js';

export const captureRunCaseSchema = z.strictObject({datasetId: z.uuid()});

@Injectable()
export class EvalCaptureService {
  constructor(private readonly repository: EvalRepository) {}

  async captureFromRun(
    runId: string,
    raw: z.infer<typeof captureRunCaseSchema>,
    authority: CaptureAuthority,
  ): Promise<EvalCaseRecord> {
    const {datasetId} = captureRunCaseSchema.parse(raw);
    const access = captureAuthoritySchema.safeParse(authority);
    if (!access.success || access.data.runId !== runId) {
      throw new AgentError('unauthorized', '需要当前运行的授权', 403);
    }
    return this.repository.captureFailure(datasetId, access.data);
  }
}
