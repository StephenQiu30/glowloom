import {createHash} from 'node:crypto';
import {z} from 'zod';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {UpstreamHttpError} from '@/infrastructure/http/http.errors.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import type {BusinessClientConfig} from '@/infrastructure/go-business/business-client.config.js';

const uuid = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const money = z.int().nonnegative();
const nonblank = z.string().regex(/\S/);
const canvasRevision = z.int().nonnegative();
const operationTarget = z.object({operation_id: uuid});
const batchTarget = z.object({batch_id: uuid});
export const approvalTargetSchema = z.xor([operationTarget, batchTarget]);
const revisionInput = {expected_canvas_revision: canvasRevision.optional()};
export const proposalToolInputs = {
  operation_propose: operationTarget.extend(revisionInput),
  operation_batch_propose: z.strictObject({
    ...batchTarget.shape,
    ...revisionInput,
  }),
};
export type ApprovalTarget = z.infer<typeof approvalTargetSchema>;
const batchCandidate = z.looseObject({
  kind: z.literal('operation_batch'),
  batch_id: uuid,
  total_micros: money,
  quote_unit: z.literal('credits').optional(),
  authorized_micros: money.optional(),
  canvas_revision: canvasRevision,
  items: z
    .array(
      z.looseObject({
        operation_id: uuid,
        model_key: nonblank,
        mode: nonblank,
        final_prompt: nonblank,
        quote_micros: money,
        authorized_micros: money.optional(),
        price_version: nonblank,
        canvas_revision: canvasRevision,
      }),
    )
    .min(1),
});
export const approvalProposalSchema = z
  .object({
    proposal_id: uuid,
    root_run_id: uuid,
    candidate_hash: digest,
    canvas_revision: canvasRevision,
    authorization_revision: z.int().positive(),
    quote_micros: money,
    budget_micros: money.optional(),
    price_version: z.string().min(1).optional(),
    candidate: z.union([
      batchCandidate,
      z.looseObject({
        operation_id: uuid,
        batch_id: z.never().optional(),
        authorized_micros: money.optional(),
      }),
    ]),
  })
  .refine(({candidate, quote_micros, budget_micros, canvas_revision}) => {
    const cap = candidate.authorized_micros ?? quote_micros;
    if (
      cap < quote_micros ||
      (candidate.authorized_micros !== undefined && budget_micros !== cap)
    )
      return false;
    if (candidate.batch_id === undefined)
      return (
        candidate.kind !== 'operation_batch' &&
        (budget_micros === undefined || budget_micros === cap)
      );
    return (
      candidate.total_micros === quote_micros &&
      (cap === quote_micros || candidate.quote_unit === 'credits') &&
      budget_micros === cap &&
      candidate.items.every(
        item =>
          (item.authorized_micros ?? item.quote_micros) >= item.quote_micros,
      ) &&
      candidate.items.reduce(
        (total, item) => total + (item.authorized_micros ?? item.quote_micros),
        0,
      ) === cap &&
      candidate.canvas_revision === canvas_revision &&
      candidate.items.reduce((total, item) => total + item.quote_micros, 0) ===
        quote_micros &&
      new Set(candidate.items.map(item => item.operation_id)).size ===
        candidate.items.length
    );
  }, 'Invalid batch membership, revision or quote total');
const confirmation = z.object({operation_id: uuid, reservation_id: uuid});
const batchConfirmation = z.object({
  batch_id: uuid,
  items: z.array(confirmation).min(1),
  confirmed_count: z.int().positive(),
  quote_total_micros: money,
  budget_revision: z.int().nonnegative(),
});
export type ApprovalConfirmation =
  z.infer<typeof confirmation> | z.infer<typeof batchConfirmation>;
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
  status: z.enum(['completed', 'failed', 'unknown', 'in_flight']),
  result: z.unknown(),
  call: z.object({call_id: uuid, input_hash: digest}),
});
type ApprovalAction = 'propose' | 'confirm';

function command(
  runId: string,
  segment: string,
  action: ApprovalAction,
  target: ApprovalTarget,
  expectedCanvasRevision?: number,
) {
  const batch = 'batch_id' in target;
  const tool = (batch ? 'operation_batch_' : 'operation_') + action;
  const id = batch ? target.batch_id : target.operation_id;
  // Go hashes canonical JSON with lexicographically ordered object keys.
  const input = {
    ...(expectedCanvasRevision === undefined
      ? {}
      : {
          expected_canvas_revision: canvasRevision.parse(
            expectedCanvasRevision,
          ),
        }),
    ...approvalTargetSchema.parse(target),
  };
  const call = {
    task_id: uuid.parse(runId),
    checkpoint_id: segment,
    attempt: 1,
    call_id: runIdentifier(segment, tool + ':' + id),
    contract_version: 'v1',
    input_hash: createHash('sha256')
      .update(JSON.stringify(input, Object.keys(input).sort()))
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
    tool,
    input,
    call,
    readPath: '/runs/' + runId + '/calls/' + call.call_id + '?' + query,
    result(raw: unknown) {
      const parsed = receipt.safeParse(raw);
      if (!parsed.success)
        throw new ApprovalReceiptError('Invalid Go business receipt');
      const row = parsed.data;
      if (
        row.root_run_id !== runId ||
        row.submission_id !== segment ||
        row.name !== tool ||
        row.call.call_id !== call.call_id ||
        row.call.input_hash !== call.input_hash
      )
        throw new ApprovalReceiptError(
          'Business receipt does not match the original command',
        );
      if (action === 'confirm' && row.status === 'failed')
        throw new ApprovalConfirmationDeclined(
          'The original Go confirmation failed',
          z
            .object({code: z.literal('operation_not_admitted')})
            .safeParse(row.result).success
            ? 'operation_not_admitted'
            : undefined,
        );
      if (row.status !== 'completed')
        throw new ApprovalReceiptError(
          'The original command has no completed receipt',
        );
      return row.result;
    },
  };
}

/** Go declined the frozen proposal. Repeating the same input cannot correct it. */
export class ApprovalProposalError extends Error {
  constructor(
    message: string,
    readonly proposalCode:
      | 'agent_budget_exceeded'
      | 'approval_proposal_declined' = 'approval_proposal_declined',
  ) {
    super(message);
  }
}
export class ApprovalReceiptError extends ApprovalProposalError {}
/** Authoritative refusal of the exact confirmation, with no task admitted. */
export class ApprovalConfirmationDeclined extends Error {
  constructor(
    message: string,
    readonly code:
      | 'operation_not_admitted'
      | 'approval_confirmation_declined' = 'approval_confirmation_declined',
  ) {
    super(message);
  }
}

export class BusinessApproval {
  constructor(
    private readonly config: BusinessClientConfig,
    private readonly httpClient = new HttpClientService(),
  ) {}

  private async request(
    path: string,
    body?: unknown,
    allowMissing = false,
    confirmationReceipt?: string,
  ): Promise<unknown> {
    try {
      return await this.httpClient.requestJson({
        method: body === undefined ? 'GET' : 'POST',
        url: this.config.businessOrigin + '/internal/agent-business' + path,
        headers: {
          Authorization: 'Bearer ' + this.config.businessToken,
          'X-Agent-Audience': 'agent-business',
        },
        ...(body === undefined ? {} : {body}),
        timeoutMs: this.config.timeoutMs ?? 15_000,
        allowNotFound: allowMissing,
      });
    } catch (error: unknown) {
      if (error instanceof UpstreamHttpError) {
        const message =
          'Go business authority returned HTTP ' + error.statusCode;
        if (body !== undefined && error.statusCode === 409) {
          let parsedBody: unknown = null;
          try {
            parsedBody = JSON.parse(error.bodyText);
          } catch {
            parsedBody = null;
          }
          // A conflict is not proof of non-admission. Resolve the original
          // identity once and let cmd.result validate its scope and input.
          if (
            confirmationReceipt &&
            z
              .object({
                code: z.enum([
                  'agent_revision_conflict',
                  'agent_budget_exceeded',
                ]),
              })
              .safeParse(parsedBody).success
          ) {
            const receipt = await this.request(
              confirmationReceipt,
              undefined,
              true,
            );
            if (receipt !== undefined) return receipt;
          }
          const problem = z
            .object({code: z.literal('agent_budget_exceeded')})
            .safeParse(parsedBody);
          if (problem.success) {
            if (
              path === '/tools/operation_confirm/execute' ||
              path === '/tools/operation_batch_confirm/execute'
            )
              throw new ApprovalConfirmationDeclined(message);
            if (
              path === '/tools/operation_propose/execute' ||
              path === '/tools/operation_batch_propose/execute'
            )
              throw new ApprovalProposalError(message, problem.data.code);
          }
        }
        if ([400, 403, 404, 409, 422].includes(error.statusCode))
          throw new ApprovalProposalError(message);
        throw new Error(message);
      }
      throw error;
    }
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
    target: ApprovalTarget,
    prepare: boolean,
    expectedCanvasRevision?: number,
  ) {
    const segment = runIdentifier(runId, 'submission:initial');
    const cmd = command(
      runId,
      segment,
      'propose',
      target,
      expectedCanvasRevision,
    );
    let stored = await this.request(cmd.readPath, undefined, true);
    if (stored === undefined) {
      if (!prepare)
        throw new ApprovalReceiptError(
          'Original Go proposal receipt is missing',
        );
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
      stored = await this.request('/tools/' + cmd.tool + '/execute', {
        grant: capability,
        call: cmd.call,
        input: cmd.input,
        max_micros: 0,
      });
    }
    const parsed = approvalProposalSchema.safeParse(cmd.result(stored));
    if (!parsed.success) throw new ApprovalReceiptError('Invalid Go proposal');
    const row = parsed.data;
    if (
      row.root_run_id !== runId ||
      ('batch_id' in target
        ? row.candidate.batch_id !== target.batch_id
        : row.candidate.batch_id !== undefined ||
          row.candidate.operation_id !== target.operation_id) ||
      (expectedCanvasRevision !== undefined &&
        row.canvas_revision !== expectedCanvasRevision)
    )
      throw new ApprovalReceiptError('Quoted operation does not match the run');
    return row;
  }

  prepare(
    runId: string,
    target: ApprovalTarget,
    expectedCanvasRevision?: number,
  ) {
    return this.readProposal(runId, target, true, expectedCanvasRevision);
  }

  async lookupConfirmation(
    runId: string,
    target: ApprovalTarget,
    decisionId: string,
    expectedCanvasRevision?: number,
  ) {
    const segment = runIdentifier(
      runId,
      'continuation:' + uuid.parse(decisionId),
    );
    const cmd = command(runId, segment, 'confirm', target);
    const stored = await this.request(cmd.readPath, undefined, true);
    if (stored === undefined) return undefined;
    const result = cmd.result(stored);
    const quote = await this.readProposal(
      runId,
      target,
      false,
      expectedCanvasRevision,
    );
    return this.confirmedOperation(result, target, quote);
  }

  private confirmedOperation(
    raw: unknown,
    target: ApprovalTarget,
    quote?: z.infer<typeof approvalProposalSchema>,
  ): ApprovalConfirmation {
    if ('batch_id' in target) {
      const parsed = batchConfirmation.safeParse(raw);
      if (!parsed.success)
        throw new ApprovalReceiptError('Invalid Go batch confirmation');
      const result = parsed.data;
      const candidate = quote?.candidate;
      if (
        !candidate?.batch_id ||
        result.batch_id !== target.batch_id ||
        result.quote_total_micros !== candidate.total_micros ||
        result.confirmed_count !== candidate.items.length ||
        result.items.length !== candidate.items.length
      )
        throw new ApprovalReceiptError(
          'Go confirmation does not match the quoted batch',
        );
      // A replay may enumerate reservations differently. Only the approved
      // proposal defines positions, including when a later task fails.
      const byOperation = new Map(
        result.items.map(item => [item.operation_id, item]),
      );
      const items = candidate.items.map(({operation_id}) => {
        const item = byOperation.get(operation_id);
        if (!item || item.reservation_id !== operation_id)
          throw new ApprovalReceiptError(
            'Go confirmation does not match the quoted members',
          );
        return item;
      });
      return {...result, items};
    }
    const result = confirmation.safeParse(raw);
    if (!result.success || result.data.operation_id !== target.operation_id)
      throw new ApprovalReceiptError(
        'Go confirmation does not match the quoted operation',
      );
    return result.data;
  }

  async confirm(
    runId: string,
    target: ApprovalTarget,
    decisionId: string,
    expectedCanvasRevision?: number,
  ) {
    const quote = await this.readProposal(
      runId,
      target,
      false,
      expectedCanvasRevision,
    );
    const segment = runIdentifier(
      runId,
      'continuation:' + uuid.parse(decisionId),
    );
    const cmd = command(runId, segment, 'confirm', target);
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
      stored = await this.request(
        '/tools/' + cmd.tool + '/execute',
        {
          grant: capability,
          call: cmd.call,
          input: cmd.input,
          max_micros: quote.budget_micros ?? quote.quote_micros,
        },
        false,
        cmd.readPath,
      );
    }
    return this.confirmedOperation(cmd.result(stored), target, quote);
  }
}
