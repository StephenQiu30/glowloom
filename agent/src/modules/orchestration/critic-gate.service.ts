import {Injectable, Optional} from '@nestjs/common';
import {createHash, randomUUID} from 'node:crypto';
import type {GatewayDispatchIdentity} from '../gateway/gateway.types.js';
import {CitationVerifierService} from '../context/citation-verifier.service.js';
import type {
  GatewayTextGenerator,
  TaskPlanSnapshot,
} from './orchestration.types.js';

const CRITIC_TIMEOUT_MS = 4_000;

export interface CriticGateInput {
  draftReply: string;
  goal: string;
  plan?: TaskPlanSnapshot;
  gaps?: readonly string[];
  confirmedConstraints?: readonly string[];
  allowedCitations: readonly string[];
  identity?: GatewayDispatchIdentity;
  modelKey?: string;
  signal?: AbortSignal;
}

export interface CriticGateResult {
  text: string;
  adjusted: boolean;
  fabricatedCitations: string[];
  notes: string[];
}

/**
 * Lightweight Pre-Delivery Critic Gate (Design 56 §4.4):
 *
 * 1. Strips any fabricated `[E*]` citations via `CitationVerifierService`;
 * 2. Ensures skipped/failed DAG steps are honestly disclosed instead of silently hidden;
 * 3. When L3 `confirmedConstraints` and a gateway model are available on multi-step
 *    DAG runs, performs a bounded 1-shot constraint consistency check (4s timeout,
 *    safe pass-through on failure).
 */
@Injectable()
export class CriticGateService {
  private readonly citationVerifier = new CitationVerifierService();

  constructor(@Optional() private readonly gateway?: GatewayTextGenerator) {}

  async verify(input: CriticGateInput): Promise<CriticGateResult> {
    const notes: string[] = [];
    let text = input.draftReply.trim();
    let adjusted = false;

    // 1. Always enforce citation anti-fabrication.
    const citationCheck = this.citationVerifier.verifyAndClean(
      text,
      input.allowedCitations,
    );
    if (citationCheck.hasFabrications) {
      text = citationCheck.text;
      adjusted = true;
      notes.push(
        `removed_fabricated_citations:${citationCheck.fabricatedCitations.join(',')}`,
      );
    }

    // 2. Optional lightweight LLM L3 constraint check (only for multi-step DAG with L3 constraints).
    if (
      input.plan &&
      input.confirmedConstraints &&
      input.confirmedConstraints.length > 0 &&
      this.gateway &&
      input.identity &&
      input.modelKey &&
      input.modelKey !== 'default' &&
      text.length <= 2000 &&
      text.length > 0
    ) {
      try {
        const prompt = [
          `用户目标：${input.goal.slice(0, 300)}`,
          `必须遵守的项目共享约定（L3）：\n${input.confirmedConstraints
            .slice(0, 8)
            .map(c => `- ${c}`)
            .join('\n')}`,
          `待交付草稿：\n${text}`,
          '如果草稿完全遵守项目约定且没有明显遗漏用户子目标，请仅回复 OK；若存在明确冲突，请直接输出修正后的完整中文答复（保持原有合法 [E*] 编号，严禁编造新编号）。',
        ].join('\n\n');
        const digest = createHash('sha256')
          .update(
            `${input.identity.orgId}:${input.identity.actorId}:${input.identity.runId ?? ''}:${input.modelKey}:${prompt}`,
          )
          .digest('hex');
        const checked = await this.gateway.generateText({
          identity: input.identity,
          requestId: randomUUID(),
          idempotencyKey: `agent-orch/critic/${digest}`,
          modelKey: input.modelKey,
          systemPrompt:
            '你是创作交付质检员。无冲突时严格只回复 OK；有冲突时仅输出修正后的答复正文。',
          messages: [{role: 'user', content: prompt}],
          maxOutputTokens: 1024,
          temperature: 0,
          reasoningEffort: 'none',
          timeoutMs: CRITIC_TIMEOUT_MS,
          ...(input.signal ? {signal: input.signal} : {}),
        });
        const trimmed = checked.text.trim();
        if (
          (!checked.finishReason || checked.finishReason === 'stop') &&
          trimmed.length > 0 &&
          !/^ok[.。!！]?$/i.test(trimmed) &&
          trimmed.length >= Math.floor(text.length * 0.8)
        ) {
          const rechecked = this.citationVerifier.verifyAndClean(
            trimmed,
            input.allowedCitations,
          );
          text = rechecked.text;
          adjusted = true;
          notes.push('critic_constraint_revision');
        }
      } catch {
        // Safe pass-through on timeout or gateway unavailability.
      }
    }

    // 3. Honest disclosure guard for failed/skipped DAG steps (BR-ORCH-05).
    const incompleteSteps = (input.plan?.steps ?? []).filter(
      s => s.status === 'failed' || s.status === 'skipped',
    );
    if (incompleteSteps.length > 0) {
      const missingNotice = incompleteSteps
        .map(
          s =>
            `- 「${s.title}」（${s.status === 'skipped' ? '已跳过' : '未完成'}${s.errorCode ? `：${s.errorCode}` : ''}）`,
        )
        .join('\n');
      if (!text.includes(missingNotice)) {
        text = `${text}\n\n> 以下计划步骤未完全执行，请知悉：\n${missingNotice}`;
        adjusted = true;
        notes.push('appended_incomplete_step_disclosure');
      }
    }

    return {
      text,
      adjusted,
      fabricatedCitations: citationCheck.fabricatedCitations,
      notes,
    };
  }
}
