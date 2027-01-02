import {readDuringAssetDelivery} from '@/modules/delivery/asset-read.helper.js';
import {
  isAssetCardSet,
  type ScriptResponseProfile,
} from '@/common/script-output.contracts.js';
import type {Logger} from 'pino';
import {
  type AssetCue,
  supplementAssetCards,
} from '@/modules/delivery/screenplay-assets.helper.js';
import {
  permitsCanvasWrite,
  dialogueLength,
  requestedFraming,
  requestedShotCount,
  requestedShotDialogue,
  requestsStoryboard,
  storyboardDiscussion,
  type TurnLimit,
} from '@/modules/tool-calling/media-turn.policy.js';
import {CitationVerifierService} from '@/modules/context/citation-verifier.service.js';
import type {RunTools} from '@/modules/mcp/run-tools.service.js';
import {
  DomainError,
  studioContext,
  type DomainSnapshot,
} from '@/modules/skill/skill-domains.loader.js';
import type {PinnedSkill} from '@/modules/skill/skill-definition.loader.js';
import type {DeliveryRegistryService} from '@/modules/delivery/delivery-registry.service.js';
import {
  type recoverDraft,
  type ReadDraftReceipt,
  type ScriptExcerptPin,
  type ShotChange,
  stageScriptAssets,
  scriptExcerptPin,
  draftInstructions,
  hasAssetAnchor,
  parseDraftResult,
  selectedDraftKinds,
  runEpisodeStoryboards,
  proposeShotField,
  orderedShotChanges,
  validShotList,
  writeCanvasDrafts,
  allowDialogueTime,
  matchesDraftReceipt,
} from '@/modules/delivery/canvas-drafts.helper.js';

type CanvasTarget = {canvas_id: string; source_run_id: string};
const citationVerifier = new CitationVerifierService();

// Select from the verified delivery contract, never from free text or
// request parameters. The gateway checks the actual upstream capability.
export function scriptResponseFor(
  {
    output,
    draftTarget,
    draftKinds,
  }: Awaited<ReturnType<typeof prepareDelivery>>,
  manifest: Record<string, unknown>,
): ScriptResponseProfile | undefined {
  if (output?.type === 'evidence-review' && !draftTarget)
    return 'review_findings_v1';
  if (
    output?.type === 'canvas-cards' &&
    draftTarget &&
    manifest.script_excerpt &&
    isAssetCardSet(draftKinds)
  )
    return 'asset_cards_v1';
  return undefined;
}

export async function prepareDelivery(
  manifest: Record<string, unknown>,
  packages: readonly PinnedSkill[],
  domain: DomainSnapshot | undefined,
  loadTarget: () => Promise<CanvasTarget | undefined>,
  limit?: TurnLimit,
  flowOutput?: DomainSnapshot['contract']['output'],
  authorGoal?: string,
) {
  const selectionRequired = domain?.contract.scope === 'canvas-selection';
  if (!!manifest.canvas_selection !== selectionRequired)
    throw new DomainError(
      'domain_contract_mismatch',
      '选区审阅需要明确的节点与画布修订。',
    );
  let output = flowOutput ?? domain?.contract.output;
  const count = manifest.card_count;
  if (
    count !== undefined ||
    (output?.type === 'canvas-cards' && output.shape === 'shot-list')
  ) {
    if (
      !domain ||
      flowOutput ||
      !manifest.script_excerpt ||
      manifest.script_episode ||
      output?.type !== 'canvas-cards' ||
      output.shape !== 'shot-list' ||
      output.count !== undefined ||
      output.kinds.length !== 1 ||
      output.kinds[0] !== 'shot' ||
      typeof count !== 'number' ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 100
    )
      throw new DomainError(
        'domain_contract_mismatch',
        '请为选定的剧本范围填写 1 到 100 的分镜数。',
      );
    output = {...output, count};
  }
  const stage = manifest.asset_delivery !== undefined;
  const episodeID = stage
    ? studioContext.safeParse(manifest.studio_context).data?.episode_id
    : undefined;
  if (
    stage &&
    (manifest.asset_delivery !== 'library' ||
      manifest.turn_mode !== 'canvas-draft' ||
      limit !== 'canvas-draft' ||
      !episodeID ||
      !scriptExcerptPin.safeParse(manifest.script_excerpt).success ||
      domain?.contract.scope !== 'current-project' ||
      packages.length !== 1 ||
      !packages[0]?.runtime ||
      packages[0].runtime.requiredInput !== 'script_excerpt' ||
      !domain.contract.skills.includes(packages[0].name) ||
      !isAssetCardSet(selectedDraftKinds(manifest, packages)) ||
      output?.type !== 'canvas-cards' ||
      !isAssetCardSet(new Set(output.kinds)) ||
      flowOutput ||
      manifest.workflow)
  )
    throw new DomainError(
      'domain_contract_mismatch',
      '请选择已确认的分集和提取资产技能。',
    );
  if (!permitsCanvasWrite(limit))
    return {
      output: output?.type === 'evidence-review' ? output : undefined,
      draftKinds: new Set<never>(),
      draftTarget: undefined,
      instructions: undefined,
      storyboard: undefined,
    };
  const cardOutput = output?.type === 'canvas-cards' ? output : undefined;
  const draftKinds =
    domain || flowOutput
      ? new Set(cardOutput?.kinds ?? [])
      : selectedDraftKinds(manifest, packages);
  // Selecting a method can also mean asking about it, editing a prompt
  // or comparing approaches. Those turns have no new shot destination.
  const namedShots = !output && draftKinds.size === 1 && draftKinds.has('shot');
  if (
    namedShots &&
    authorGoal &&
    (storyboardDiscussion(authorGoal) ||
      (!requestsStoryboard(authorGoal) &&
        /(?:首帧|尾帧|视频)提示词/u.test(authorGoal)))
  )
    draftKinds.clear();
  const shotGoal = namedShots && draftKinds.size ? authorGoal : undefined;
  const requestedShots = shotGoal
    ? requestedShotCount(shotGoal)
    : cardOutput?.kinds.length === 1 && cardOutput.kinds[0] === 'shot'
      ? cardOutput.count
      : undefined;
  const requiredDialogue = shotGoal ? requestedShotDialogue(shotGoal) : [];
  const words =
    output?.type === 'shot-field' &&
    manifest.shot_field === 'dialogue' &&
    authorGoal
      ? dialogueLength(authorGoal)
      : undefined;
  const framing =
    output?.type === 'shot-field' &&
    manifest.shot_field === 'framing' &&
    authorGoal
      ? requestedFraming(authorGoal)
      : undefined;
  if (requestedShots && requestedShots > 100)
    throw new DomainError(
      'domain_contract_mismatch',
      '一次最多拆成 100 镜，请分段创作。',
    );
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
    stageEpisode: episodeID,
    draftTarget,
    draftKinds,
    requestedShots,
    requiredDialogue,
    words,
    framing,
    estimateDialogue:
      !!manifest.script_excerpt &&
      !/(?:秒|时长|限时|seconds?)/iu.test(authorGoal ?? ''),
    instructions: draftTarget
      ? draftInstructions(draftKinds) +
        (requestedShots ? '\n本轮恰好交付 ' + requestedShots + ' 镜。' : '') +
        (count !== undefined
          ? '\n只交付 ' +
            String(count) +
            ' 张分镜，按原文顺序排列。每镜必须填写 image_prompt 和 video_prompt。'
          : '')
      : undefined,
    storyboard:
      episode !== undefined && draftTarget
        ? {
            episode,
            draftTarget,
            ...(cardOutput?.count !== undefined
              ? {expectedShots: cardOutput.count}
              : {}),
          }
        : undefined,
  };
}

type Delivery = Awaited<ReturnType<typeof prepareDelivery>> & {
  confirmed?: Awaited<ReturnType<typeof recoverDraft>>;
  assetExcerpt?: string | undefined;
  assetCues?: AssetCue[] | undefined;
};
interface DeliveryOptions {
  runId: string;
  readReceipt?: ReadDraftReceipt;
  signal: AbortSignal;
  logger: Logger;
  tools: Pick<RunTools, 'discoveredTools' | 'authorize'>;
}

export async function deliverEpisode(
  {episode, draftTarget, expectedShots}: NonNullable<Delivery['storyboard']>,
  {
    runId,
    tools,
    signal,
    logger,
    readReceipt,
    generate,
    emit,
    onUnconfirmed,
  }: DeliveryOptions & {
    generate: (
      scene: string,
      sequence: number,
      repair?: boolean,
    ) => Promise<string>;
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
    async (scene, sequence, repair) => {
      const text = await generate(scene, sequence, repair);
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
    expectedShots,
    readReceipt,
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
  shotChange: ShotChange | ShotChange[] | undefined;
  loadCanvasId: () => Promise<string | undefined>;
  registry: DeliveryRegistryService;
  onUnconfirmed?: (draft: string) => void;
}

// Model prose may invent extra cards or claim an adoption that the canvas
// receipt cannot prove. Replays can also return a previously edited title.
function excerptAssetSummary(nodes: readonly {kind: string; title: string}[]) {
  const groups = [
    ['character', '角色', '角色造型与参考图'],
    ['scene', '场景', '场景时段'],
    ['prop', '道具', '道具归属和使用人'],
  ] as const;
  const rows = [],
    checks = [];
  for (const [kind, label, check] of groups) {
    const titles = nodes
      .filter(n => n.kind === kind)
      .map(n =>
        n.title
          .trim()
          .replace(/\s+/gu, ' ')
          .replace(/[\\`*_\[\]<>|]/gu, '\\$&'),
      );
    if (!titles.length) continue;
    rows.push(`- ${label} ${titles.length} 张 · ${titles.join('、')}`);
    checks.push(check);
  }
  return [
    `共 ${nodes.length} 张候选卡。\n`,
    ...rows,
    '\n制作前请对照原文核对' + checks.join('、') + '。',
  ].join('\n');
}

export async function deliverReply(
  assistantText: string,
  {
    output,
    draftKinds,
    stageEpisode,
    draftTarget,
    requestedShots,
    requiredDialogue,
    words,
    framing,
    confirmed,
    assetExcerpt,
    assetCues,
    estimateDialogue,
  }: Delivery,
  {
    runId,
    tools,
    signal,
    logger,
    readReceipt,
    registry,
    source,
    shotChange,
    loadCanvasId,
    onUnconfirmed,
  }: ReplyOptions,
) {
  const {discoveredTools, evidence, missing} = tools;
  signal.throwIfAborted();
  let checkedDraft: ReturnType<typeof parseDraftResult>;
  let checkedChanges: ReturnType<typeof orderedShotChanges> | undefined;
  if (output) {
    if (stageEpisode)
      await readDuringAssetDelivery(signal, () => tools.authorize());
    else await tools.authorize();
    if (output.type === 'canvas-scene' && !tools.scene)
      throw new DomainError(
        'domain_dependency_unavailable',
        '尚未确认内容已写入画布，请先检查原任务的写入结果。',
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
    } else if (output.type === 'shot-field' && Array.isArray(shotChange)) {
      try {
        checkedChanges = orderedShotChanges(shotChange, assistantText);
      } catch {
        throw new DomainError(
          'domain_contract_mismatch',
          '请为每个所选分镜返回一项有效修改。',
        );
      }
      if (
        checkedChanges.some(
          ({after}) =>
            !registry.validate(after, {
              deliveryKind: output.type,
              deliveryKinds: [...draftKinds],
            }).valid,
        )
      )
        throw new DomainError(
          'domain_contract_mismatch',
          '每项分镜建议只能包含一个单行字段。',
        );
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
          stageEpisode
            ? (check.reason?.replace(/未写入画布。$/u, '本集未入库。') ??
                '卡片未通过校验，本集未入库。')
            : (check.reason ?? 'Delivery contract validation failed'),
        );
      checkedDraft = check.draft;
      if (
        output.type === 'canvas-cards' &&
        output.shape === 'shot-list' &&
        !validShotList(checkedDraft?.cards)
      ) {
        throw new DomainError(
          'domain_contract_mismatch',
          '分镜需要各一行画面描述、景别、对白、首帧提示词和视频提示词。',
        );
      }
    }
  }
  if (shotChange) {
    if (
      words &&
      !Array.isArray(shotChange) &&
      shotChange.field === 'dialogue'
    ) {
      const spoken = assistantText
        .trim()
        .replace(/^[^：:\n。！？]{1,22}[：:]/u, '');
      const count = spoken.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
      if (
        !count ||
        (words.maximum ? count > words.count : count !== words.count)
      )
        throw new DomainError(
          'domain_contract_mismatch',
          '建议未满足对白字数要求，请重试。',
        );
    }
    if (
      framing &&
      !Array.isArray(shotChange) &&
      shotChange.field === 'framing' &&
      assistantText.trim() !== framing
    )
      throw new DomainError(
        'domain_contract_mismatch',
        '建议与指定的景别不一致，请重试。',
      );
    const target = await loadCanvasId();
    if (!target)
      throw new DomainError(
        'domain_dependency_unavailable',
        '无法读取分镜所属画布。',
      );
    await tools.authorize();
    signal.throwIfAborted();
    if (Array.isArray(shotChange)) {
      if (!checkedChanges)
        throw new DomainError('domain_contract_mismatch', '缺少分镜交付约定。');
      const proposals = [];
      for (const change of checkedChanges) {
        signal.throwIfAborted();
        await tools.authorize();
        const proposal = await proposeShotField(
          discoveredTools,
          runId,
          {...change, canvas_id: target},
          signal,
          true,
        ).catch(() => {
          signal.throwIfAborted();
          throw new DomainError(
            'domain_dependency_unavailable',
            '镜头内容已变化或建议回执不可用，请重新核对。',
          );
        });
        proposals.push(proposal);
      }
      return {
        assistantText:
          '已准备 ' + proposals.length + ' 项分镜修改建议，等待你逐项采用。',
        details: {shot_field_proposals: proposals},
        fabricatedCitationCount: 0,
      };
    }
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
    const storyboard = draftKinds.size === 1 && draftKinds.has('shot');
    const result =
      checkedDraft ??
      parseDraftResult(
        assistantText,
        draftKinds,
        storyboard && !output && !confirmed ? 'storyboard' : undefined,
      );
    if (result) {
      assistantText = result.reply;
      if (result.cards.length) {
        if (
          assetExcerpt !== undefined &&
          !hasAssetAnchor(result.cards, assetExcerpt)
        )
          throw new DomainError(
            'domain_contract_mismatch',
            stageEpisode
              ? '候选缺少有效说明，或与本集原文无法对应。请核对范围后重试。'
              : '整批资产卡都无法与所选剧本中的名称或原句对应，未写入画布。请核对选文后重试。',
          );
        if (
          source &&
          assetExcerpt &&
          assetCues?.length &&
          !confirmed &&
          output?.type === 'canvas-cards' &&
          output.count === undefined &&
          isAssetCardSet(draftKinds)
        )
          result.cards = supplementAssetCards(result.cards, assetCues);
        if (stageEpisode) {
          if (!source || !assetExcerpt || confirmed)
            throw new DomainError(
              'domain_contract_mismatch',
              '无法核实分集原文。',
            );
          const saved = await stageScriptAssets(
            discoveredTools,
            runId,
            draftTarget.canvas_id,
            stageEpisode,
            source,
            result.cards,
            signal,
            readReceipt,
          );
          return {
            assistantText:
              '本集提取了 ' +
              String(saved.candidates.length) +
              ' 项候选，入库结果见全剧拆解。',
            fabricatedCitationCount: 0,
            details: {script_assets: saved},
          };
        }
        if (requestedShots && result.cards.length !== requestedShots)
          throw new DomainError(
            'domain_contract_mismatch',
            '镜头数量与要求不符，未写入画布。请重试。',
          );
        for (const {position, text, repeated} of requiredDialogue ?? []) {
          const line = result.cards[position - 1]?.text
            .split('\n')
            .find(value => value.startsWith('对白：'))
            ?.slice(3)
            .trim();
          if (!line?.includes(text))
            throw new DomainError(
              'domain_contract_mismatch',
              '第 ' + position + ' 镜没有保留指定对白，未写入画布。请重试。',
            );
          // Small models sometimes copy a numbered line into every shot.
          // Only clear an exact whole-field duplicate, never a different
          // speaker, a longer line, a sign, or a repeat the author requested.
          if (!repeated && line === text)
            for (const [i, card] of result.cards.entries()) {
              if (i + 1 === position) continue;
              card.text = card.text
                .split('\n')
                .map(value => (value === '对白：' + text ? '对白：无' : value))
                .join('\n');
            }
        }
        if (storyboard && estimateDialogue) allowDialogueTime(result.cards);
        if (!output) await tools.authorize();
        signal.throwIfAborted();
        const write =
          confirmed ??
          (await writeCanvasDrafts(
            discoveredTools,
            runId,
            draftTarget.source_run_id,
            result.cards,
            signal,
            draftTarget.canvas_id,
            source,
            undefined,
            reason =>
              logger.warn(
                {runId, reason},
                'Canvas draft write not acknowledged',
              ),
            readReceipt,
          ));
        if (
          (output?.type === 'canvas-cards' || storyboard) &&
          !matchesDraftReceipt(write, result.cards, source)
        ) {
          signal.throwIfAborted();
          await tools.authorize();
          onUnconfirmed?.(
            [
              '画布写入待确认，请先核对原任务。以下是本次草稿。',
              ...result.cards.map(
                card => '### ' + card.title + '\n\n' + card.text,
              ),
            ].join('\n\n'),
          );
          throw new DomainError(
            'domain_dependency_unavailable',
            '尚未收到对应的画布写入回执，可从原任务重试。',
          );
        }
        delivery = {...write, canvas_id: draftTarget.canvas_id};
        const assets =
          write.status !== 'pending' &&
          write.nodes?.every(n =>
            ['character', 'scene', 'prop'].includes(n.kind),
          )
            ? write.nodes
            : undefined;
        if (assets && write.status !== 'pending' && write.source)
          assistantText = excerptAssetSummary(assets);
        if (write.status === 'written' && !storyboard) {
          if (assets && !write.source) {
            const count = (kind: string) =>
              assets.filter(n => n.kind === kind).length;
            const totals =
              '共 ' +
              assets.length +
              ' 张候选卡，角色 ' +
              count('character') +
              ' 张、场景 ' +
              count('scene') +
              ' 张、道具 ' +
              count('prop') +
              ' 张。';
            assistantText = assistantText
              .replace(
                /^[^\n]*(?:已(?:写入|生成|创建)|共(?:计)?|合计)\s*\d+\s*张[^\n]*$/gmu,
                '',
              )
              .trim();
            assistantText += '\n\n' + totals;
          }
          assistantText += '\n\n草稿已写入画布。';
        }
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
      if (storyboard)
        throw new DomainError(
          'domain_contract_mismatch',
          '分镜格式不完整，未写入画布。请重试。',
        );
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
  const reviewed = output?.type === 'evidence-review' && !missing.length;
  const continuation = reviewed ? evidence.reviewContinuation() : undefined;
  const pairs = reviewed ? evidence.reviewPairs : undefined;
  return {
    assistantText,
    fabricatedCitationCount,
    details: delivery
      ? {canvas_draft: delivery}
      : missing.length
        ? {missing_tools: missing}
        : {
            ...(continuation ? {review_continuation: continuation} : {}),
            ...(pairs ? {review_pairs: pairs} : {}),
          },
  };
}
