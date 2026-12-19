import type {Logger} from 'pino';
import {
  permitsCanvasWrite,
  type TurnLimit,
} from '../tool-calling/media-turn.policy.js';
import {CitationVerifierService} from '../context/citation-verifier.service.js';
import type {RunTools} from '../mcp/run-tools.service.js';
import {
  DomainError,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import type {PinnedSkill} from '../skill/skill-definition.loader.js';
import type {DeliveryRegistryService} from './delivery-registry.service.js';
import {
  type ScriptExcerptPin,
  type ShotChange,
  draftInstructions,
  parseDraftResult,
  selectedDraftKinds,
  runEpisodeStoryboards,
  proposeShotField,
  writeCanvasDrafts,
} from './canvas-drafts.helper.js';

type CanvasTarget = {canvas_id: string; source_run_id: string};
const citationVerifier = new CitationVerifierService();

export async function prepareDelivery(
  manifest: Record<string, unknown>,
  packages: readonly PinnedSkill[],
  domain: DomainSnapshot | undefined,
  loadTarget: () => Promise<CanvasTarget | undefined>,
  limit?: TurnLimit,
) {
  const selectionRequired = domain?.contract.scope === 'canvas-selection';
  if (!!manifest.canvas_selection !== selectionRequired)
    throw new DomainError(
      'domain_contract_mismatch',
      '选区审阅需要明确的节点与画布修订。',
    );
  const output = domain?.contract.output;
  if (!permitsCanvasWrite(limit))
    return {
      output: output?.type === 'evidence-review' ? output : undefined,
      draftKinds: new Set<never>(),
      draftTarget: undefined,
      instructions: undefined,
      storyboard: undefined,
    };
  const cardOutput = output?.type === 'canvas-cards' ? output : undefined;
  const draftKinds = domain
    ? new Set(cardOutput?.kinds ?? [])
    : selectedDraftKinds(manifest, packages);
  const draftTarget =
    !manifest.workflow && draftKinds.size ? await loadTarget() : undefined;
  if (cardOutput && !draftTarget)
    throw new DomainError(
      'domain_dependency_unavailable',
      '此交付需要先绑定可写画布。',
    );
  const episode = manifest.script_episode;
  if (
    episode !== undefined &&
    (!cardOutput?.kinds.includes('shot') ||
      !draftTarget ||
      manifest.workflow ||
      manifest.script_excerpt !== undefined ||
      selectionRequired)
  )
    throw new DomainError(
      'domain_contract_mismatch',
      '请选择支持分镜卡片交付的整集分镜能力。',
    );
  return {
    output,
    draftTarget,
    draftKinds,
    instructions: draftTarget ? draftInstructions(draftKinds) : undefined,
    storyboard:
      episode !== undefined && draftTarget ? {episode, draftTarget} : undefined,
  };
}

type Delivery = Awaited<ReturnType<typeof prepareDelivery>>;
interface DeliveryOptions {
  runId: string;
  signal: AbortSignal;
  logger: Logger;
  tools: Pick<RunTools, 'discoveredTools' | 'authorize'>;
}

export async function deliverEpisode(
  {episode, draftTarget}: NonNullable<Delivery['storyboard']>,
  {
    runId,
    tools,
    signal,
    logger,
    generate,
    emit,
    onUnconfirmed,
  }: DeliveryOptions & {
    generate: (scene: string, sequence: number) => Promise<string>;
    emit: (name: string, data: Record<string, unknown>) => Promise<void>;
    onUnconfirmed: (text: string) => void;
  },
) {
  const progress = await runEpisodeStoryboards(
    tools.discoveredTools,
    runId,
    draftTarget.source_run_id,
    draftTarget.canvas_id,
    episode,
    signal,
    async (scene, sequence) => {
      const text = await generate(scene, sequence);
      // A domain grant may change while the model generates the scene.
      await tools.authorize();
      return text;
    },
    (episode, scene, total, title, shots) =>
      emit('episode.scene.completed', {
        episode_id: episode,
        total,
        scene,
        title,
        shots,
      }),
    onUnconfirmed,
    reason =>
      logger.warn({runId, reason}, 'Storyboard canvas write not acknowledged'),
  );
  return {
    details: {episode_storyboard: progress},
    assistantText: `本集 ${progress.scenes} 场分镜已齐备。本轮完成 ${progress.written} 场，其余沿用已有分镜。`,
  };
}

interface ReplyOptions extends DeliveryOptions {
  tools: DeliveryOptions['tools'] &
    Pick<RunTools, 'evidence' | 'missing' | 'scene'>;
  source: ScriptExcerptPin | undefined;
  shotChange: ShotChange | undefined;
  loadCanvasId: () => Promise<string | undefined>;
  registry: DeliveryRegistryService;
}

export async function deliverReply(
  assistantText: string,
  {output, draftKinds, draftTarget}: Delivery,
  {
    runId,
    tools,
    signal,
    logger,
    registry,
    source,
    shotChange,
    loadCanvasId,
  }: ReplyOptions,
) {
  const {discoveredTools, evidence, missing} = tools;
  signal.throwIfAborted();
  let checkedDraft: ReturnType<typeof parseDraftResult>;
  if (output) {
    await tools.authorize();
    if (output.type === 'canvas-scene' && !tools.scene)
      throw new DomainError(
        'domain_dependency_unavailable',
        '尚未核实画布新增节点，请先检查原任务的写入结果。',
      );
    if (output.type === 'evidence-review') {
      try {
        assistantText = evidence.review(assistantText, output.minEpisodes);
      } catch (error) {
        throw new DomainError(
          'domain_contract_mismatch',
          error instanceof Error ? error.message : '审稿证据不完整。',
        );
      }
    } else {
      const check = registry.validate(assistantText, {
        deliveryKind: output.type,
        deliveryKinds: [...draftKinds],
        ...(output.type === 'canvas-cards' && output.count !== undefined
          ? {deliveryCount: output.count}
          : {}),
      });
      if (!check.valid)
        throw new DomainError(
          'domain_contract_mismatch',
          check.reason ?? 'Delivery contract validation failed',
        );
      checkedDraft = check.draft;
    }
  }
  if (shotChange) {
    const target = await loadCanvasId();
    if (!target)
      throw new DomainError(
        'domain_dependency_unavailable',
        '无法读取分镜所属画布。',
      );
    await tools.authorize();
    signal.throwIfAborted();
    const proposal = await proposeShotField(
      discoveredTools,
      runId,
      {...shotChange, canvas_id: target, after: assistantText.trim()},
      signal,
    ).catch(() => {
      throw new DomainError(
        'domain_dependency_unavailable',
        '创建建议时镜头字段已变化或回执不可用，请重新核对。',
      );
    });
    return {
      assistantText: '已准备单镜修改建议，等待你采用。',
      details: {shot_field_proposal: proposal},
      fabricatedCitationCount: 0,
    };
  }
  let delivery: Record<string, unknown> | undefined;
  if (draftTarget) {
    const result = checkedDraft ?? parseDraftResult(assistantText, draftKinds);
    if (result) {
      assistantText = result.reply;
      if (result.cards.length) {
        if (!output) await tools.authorize();
        signal.throwIfAborted();
        const write = await writeCanvasDrafts(
          discoveredTools,
          runId,
          draftTarget.source_run_id,
          result.cards,
          signal,
          draftTarget.canvas_id,
          source,
        );
        if (
          output?.type === 'canvas-cards' &&
          (write.status === 'pending' ||
            !write.nodes?.length ||
            !write.content_revision)
        )
          throw new DomainError(
            'domain_dependency_unavailable',
            '尚未取得画布节点回执，可从原任务重试。',
          );
        delivery = {...write, canvas_id: draftTarget.canvas_id};
        if (write.status === 'written') assistantText += '\n\n草稿已写入画布。';
        if (write.status === 'pending') {
          assistantText += '\n\n画布写入结果待确认，可在此轮重试。';
          assistantText += result.cards
            .map(card => `\n\n### ${card.title}\n\n${card.text}`)
            .join('');
        }
        if (write.status === 'reused')
          assistantText += '\n\n已保留这轮原有的画布草稿。';
      }
    } else {
      delivery = {
        status: 'unstructured',
        canvas_id: draftTarget.canvas_id,
      };
      assistantText += '\n\n未收到可写入画布的结构化草稿。';
    }
  }
  let fabricatedCitationCount = 0;
  if (!output && assistantText.trim().length > 0) {
    const citationCheck = citationVerifier.verifyAndClean(
      assistantText,
      evidence.sources.map(src => src.key),
    );
    fabricatedCitationCount = citationCheck.fabricatedCitations.length;
    if (citationCheck.hasFabrications) {
      logger.warn(
        {
          runId,
          fabricatedCitations: citationCheck.fabricatedCitations,
          verifiedCitations: citationCheck.verifiedCitations,
        },
        'Stripped fabricated [E*] citations from free-text assistant reply',
      );
      assistantText = citationCheck.text;
    }
  }
  return {
    assistantText,
    fabricatedCitationCount,
    details: delivery
      ? {canvas_draft: delivery}
      : missing.length
        ? {missing_tools: missing}
        : {},
  };
}
