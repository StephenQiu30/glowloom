import {Inject, Injectable} from '@nestjs/common';
import {createHash, randomUUID} from 'node:crypto';
import {
  GATEWAY_ORCHESTRATOR_TOKEN,
  type GatewayDispatchIdentity,
  type GatewayOrchestratorLike,
} from '@/modules/gateway/gateway.types.js';
const SUMMARY_TIMEOUT_MS = 10_000;

@Injectable()
export class SessionSummarizerService {
  constructor(
    @Inject(GATEWAY_ORCHESTRATOR_TOKEN)
    private readonly gateway: Pick<GatewayOrchestratorLike, 'generateText'>,
  ) {}

  async summarizeSessionTranscript(input: {
    identity: GatewayDispatchIdentity;
    modelKey: string;
    transcript: string;
    signal?: AbortSignal;
  }): Promise<string> {
    const trimmed = input.transcript.trim().slice(0, 6_000);
    if (!trimmed) return '';
    const digest = createHash('sha256')
      .update(
        `${input.identity.orgId}:${input.identity.projectId ?? ''}:${trimmed}`,
      )
      .digest('hex');

    const result = await this.gateway.generateText({
      identity: input.identity,
      requestId: randomUUID(),
      idempotencyKey: `agent-memory/summary/${digest}`,
      modelKey: input.modelKey,
      systemPrompt:
        '你是会话记忆压缩助手。请将对话片段压缩为高信噪比结构化 JSON（总字数 ≤ 450 字），严格遵守：严禁抄录大段剧本或参考资料原文，严禁保留任何密钥/令牌，仅记录用户诉求、已确定决策、待决问题、画布节点引用和证据编号。只输出合法 JSON：{"schemaVersion":1,"text":"...","goals":[...],"decisions":[...],"openQuestions":[...]}',
      messages: [{role: 'user', content: trimmed}],
      maxOutputTokens: 512,
      temperature: 0,
      reasoningEffort: 'none',
      timeoutMs: SUMMARY_TIMEOUT_MS,
      ...(input.signal ? {signal: input.signal} : {}),
    });
    return result.text.trim();
  }
}
