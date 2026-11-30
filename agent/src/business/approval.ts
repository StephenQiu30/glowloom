import { createHash } from 'node:crypto';
import { z } from 'zod';
import { runIdentifier } from '../skills/run-skills.js';
import type { BusinessMcpConfig } from './mcp-client.js';

const uuid = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const approvalProposalSchema = z.object({
  proposal_id: uuid,
  root_run_id: uuid,
  candidate_hash: digest,
  canvas_revision: z.int().nonnegative(),
  authorization_revision: z.int().positive(),
  quote_micros: z.int().nonnegative(),
  budget_micros: z.int().nonnegative().optional(),
  price_version: z.string().min(1).optional(),
  candidate: z.looseObject({ operation_id: uuid }),
});
const confirmation = z.object({ operation_id: uuid, reservation_id: uuid });
const authority = z.object({
  root_run_id: uuid,
  submission_id: uuid,
  authorization_revision: z.int().positive(),
  owner_epoch: z.int().nonnegative(),
  barrier: z.boolean(),
  terminal: z.boolean(),
  current: z
    .object({
      decision_id: uuid,
      root_run_id: uuid,
      action: z.string(),
      authorization_revision: z.int().positive(),
      proposal_id: uuid.optional(),
      candidate_hash: digest.optional(),
    })
    .optional(),
});
const grant = z.looseObject({
  root_run_id: uuid,
  submission_id: uuid,
  grant_id: uuid,
  authorization_revision: z.int().positive(),
});
const receipt = z.object({
  root_run_id: uuid,
  submission_id: uuid,
  name: z.string(),
  kind: z.literal('tool'),
  status: z.literal('completed'),
  result: z.unknown(),
  call: z.object({ call_id: uuid, input_hash: digest }),
});
type OperationTool = 'operation_propose' | 'operation_confirm';

function command(
  runId: string,
  segment: string,
  tool: OperationTool,
  op: string,
  expectedCanvasRevision?: number,
) {
  // Go hashes canonical JSON with lexicographically ordered object keys.
  const input = {
    ...(expectedCanvasRevision === undefined
      ? {}
      : {
          expected_canvas_revision: z
            .int()
            .nonnegative()
            .parse(expectedCanvasRevision),
        }),
    operation_id: uuid.parse(op),
  };
  const call = {
    task_id: uuid.parse(runId),
    checkpoint_id: segment,
    attempt: 1,
    call_id: runIdentifier(segment, tool + ':' + op),
    contract_version: 'v1',
    input_hash: createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex'),
  };
  const query = new URLSearchParams({
    submission_id: segment,
    task_id: runId,
    checkpoint_id: segment,
    attempt: '1',
    contract_version: call.contract_version,
    input_hash: call.input_hash,
  });
  return {
    input,
    call,
    readPath: '/runs/' + runId + '/calls/' + call.call_id + '?' + query,
    result(raw: unknown) {
      const row = receipt.parse(raw);
      if (
        row.root_run_id !== runId ||
        row.submission_id !== segment ||
        row.name !== tool ||
        row.call.call_id !== call.call_id ||
        row.call.input_hash !== call.input_hash
      )
        throw new Error('Business receipt does not match the original command');
      return row.result;
    },
  };
}

/** Go declined the frozen proposal. Repeating the same input cannot correct it. */
export class ApprovalProposalError extends Error {}

export class BusinessApproval {
  constructor(private readonly config: BusinessMcpConfig) {}

  private async request(
    path: string,
    body?: unknown,
    allowMissing = false,
  ): Promise<unknown> {
    const response = await fetch(
      this.config.businessOrigin + '/internal/agent-business' + path,
      {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + this.config.businessToken,
          'X-Agent-Audience': 'agent-business',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 15_000),
      },
    );
    if (allowMissing && response.status === 404) return undefined;
    if (!response.ok) {
      const message = 'Go business authority returned HTTP ' + response.status;
      if ([400, 403, 404, 409, 422].includes(response.status))
        throw new ApprovalProposalError(message);
      throw new Error(message);
    }
    return response.json() as Promise<unknown>;
  }

  private async current(runId: string) {
    const auth = authority.parse(
      await this.request('/runs/' + uuid.parse(runId) + '/decisions'),
    );
    if (auth.root_run_id !== runId || auth.terminal)
      throw new Error('Run is no longer authorized');
    return auth;
  }

  private async readProposal(
    runId: string,
    op: string,
    prepare: boolean,
    expectedCanvasRevision?: number,
  ) {
    const segment = runIdentifier(runId, 'submission:initial');
    const cmd = command(
      runId,
      segment,
      'operation_propose',
      op,
      expectedCanvasRevision,
    );
    let stored = await this.request(cmd.readPath, undefined, true);
    if (stored === undefined) {
      if (!prepare) throw new Error('Original Go proposal receipt is missing');
      const auth = await this.current(runId);
      if (auth.barrier || auth.submission_id !== segment)
        throw new Error('Original submission cannot prepare a proposal');
      const capability = grant.parse(
        await this.request('/grants', {
          root_run_id: runId,
          submission_id: segment,
          owner_epoch: Math.max(1, auth.owner_epoch),
          authorization_revision: auth.authorization_revision,
          lease_until: new Date(Date.now() + 30_000).toISOString(),
        }),
      );
      if (
        capability.root_run_id !== runId ||
        capability.submission_id !== segment
      )
        throw new Error('Go grant does not match proposal');
      stored = await this.request('/tools/operation_propose/execute', {
        grant: capability,
        call: cmd.call,
        input: cmd.input,
        max_micros: 0,
      });
    }
    const row = approvalProposalSchema.parse(cmd.result(stored));
    if (
      row.root_run_id !== runId ||
      row.candidate.operation_id !== op ||
      (expectedCanvasRevision !== undefined &&
        row.canvas_revision !== expectedCanvasRevision)
    )
      throw new Error('Quoted operation does not match the run');
    return row;
  }

  prepare(runId: string, operationId: string, expectedCanvasRevision?: number) {
    return this.readProposal(runId, operationId, true, expectedCanvasRevision);
  }

  async lookupConfirmation(
    runId: string,
    operationId: string,
    decisionId: string,
  ) {
    const segment = runIdentifier(
      runId,
      'continuation:' + uuid.parse(decisionId),
    );
    const cmd = command(runId, segment, 'operation_confirm', operationId);
    const stored = await this.request(cmd.readPath, undefined, true);
    if (stored === undefined) return undefined;
    return this.confirmedOperation(cmd.result(stored), operationId);
  }

  private confirmedOperation(raw: unknown, operationId: string) {
    const result = confirmation.parse(raw);
    if (result.operation_id !== operationId)
      throw new Error('Go confirmed another operation');
    return result;
  }

  async confirm(
    runId: string,
    operationId: string,
    decisionId: string,
    expectedCanvasRevision?: number,
  ) {
    const quote = await this.readProposal(
      runId,
      operationId,
      false,
      expectedCanvasRevision,
    );
    const segment = runIdentifier(
      runId,
      'continuation:' + uuid.parse(decisionId),
    );
    const cmd = command(runId, segment, 'operation_confirm', operationId);
    // The original receipt is authoritative even after a later stop or ownership change.
    let stored = await this.request(cmd.readPath, undefined, true);
    if (stored === undefined) {
      const auth = await this.current(runId);
      const decision = auth.current;
      if (
        decision?.action !== 'approve' ||
        decision.root_run_id !== runId ||
        decision.decision_id !== decisionId ||
        decision.proposal_id !== quote.proposal_id ||
        decision.candidate_hash !== quote.candidate_hash ||
        decision.authorization_revision !== auth.authorization_revision
      )
        throw new Error(
          'Current approval does not authorize the original quoted operation',
        );
      const capability = grant.parse(
        await this.request('/runs/' + runId + '/quiesced', {
          receipt_id: runIdentifier(decisionId, 'quiesced'),
          decision_id: decisionId,
          authorization_revision: auth.authorization_revision,
          owner_epoch: auth.owner_epoch,
          continuation_id: segment,
          lease_until: new Date(Date.now() + 30_000).toISOString(),
        }),
      );
      if (
        capability.root_run_id !== runId ||
        capability.submission_id !== segment ||
        capability.authorization_revision !== auth.authorization_revision
      )
        throw new Error('Go grant does not match continuation');
      stored = await this.request('/tools/operation_confirm/execute', {
        grant: capability,
        call: cmd.call,
        input: cmd.input,
        max_micros: quote.quote_micros,
      });
    }
    return this.confirmedOperation(cmd.result(stored), operationId);
  }
}
