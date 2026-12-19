import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import {openPinnedEvidence} from '../context/run-evidence.store.js';
import {permitsCanvasWrite} from '../tool-calling/media-turn.policy.js';
import type {RunTools} from '../mcp/run-tools.service.js';
import {
  DomainError,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import {
  scriptExcerptPin,
  readScriptExcerpt,
  readCanvasSelection,
  shotFieldName,
} from '../delivery/canvas-drafts.helper.js';
import {conversationReferences} from './conversation-references.helper.js';
import {mediaPlanningContext} from './media-planning.helper.js';
import type {StartRunInput} from './session.types.js';

// Resolve versioned inputs before generation and keep the same selection for delivery.
export async function prepareRunInput(
  input: Pick<StartRunInput, 'goal' | 'input' | 'manifest'>,
  runId: string,
  domain: DomainSnapshot | undefined,
  tools: Pick<RunTools, 'modelTools' | 'internalTools' | 'discoveredTools'> &
    Partial<Pick<RunTools, 'mediaRead' | 'limit' | 'imageReference'>>,
  signal: AbortSignal,
) {
  const {modelTools, internalTools, discoveredTools} = tools;
  const selectionRequired = domain?.contract.scope === 'canvas-selection';
  const cardOutput = domain?.contract.output.type === 'canvas-cards';
  const hasCanvasReferences = input.manifest.canvas_references !== undefined;
  const graph = input.manifest.workflow !== undefined;
  const source =
    input.manifest.script_excerpt === undefined
      ? undefined
      : scriptExcerptPin.parse(input.manifest.script_excerpt);
  if (source && !cardOutput)
    throw new DomainError(
      'domain_contract_mismatch',
      '选段需要支持画布草稿的制作能力。',
    );
  const excerpt = source
    ? await readScriptExcerpt(discoveredTools, runId, source, signal)
    : undefined;
  const selected = selectionRequired
    ? await readCanvasSelection(
        discoveredTools,
        runId,
        input.manifest.canvas_selection,
        signal,
      ).catch(() => {
        throw new DomainError(
          'domain_dependency_unavailable',
          '画布选区已变化或当前无权读取，请重新选择节点。',
        );
      })
    : undefined;
  const field =
    domain?.contract.output.type === 'shot-field'
      ? shotFieldName.parse(input.manifest.shot_field)
      : undefined;
  if (!field && input.manifest.shot_field !== undefined)
    throw new DomainError('domain_contract_mismatch', '此运行未选择单镜字段。');
  const shot = selected?.length === 1 ? selected[0] : undefined;
  const before = field && shot?.fields?.[field];
  if (field && (!before || !shot?.shot_id))
    throw new DomainError(
      'domain_contract_mismatch',
      '请选择一张含对应字段的正式分镜草稿。',
    );
  const storyboardTargets = input.input?.storyboard_targets;
  let userGoal =
    !domain && Array.isArray(storyboardTargets) && storyboardTargets.length
      ? `${input.goal}\n\n<storyboard_targets>${JSON.stringify(storyboardTargets)}</storyboard_targets>`
      : excerpt && source
        ? `${input.goal}\n\n以下是正式版本 ${source.version_id} 中选定的剧本文字。\n<source>\n${excerpt}\n</source>`
        : selected
          ? `${input.goal}\n\n本轮选择的画布节点：\n${JSON.stringify(selected)}${field ? '\n只返回新' + (field === 'framing' ? '景别' : '对白') + '的单行文字，等待创作者采用。' : ''}`
          : input.goal;
  if (hasCanvasReferences) {
    const referenced = await readCanvasSelection(
      internalTools,
      runId,
      input.manifest.canvas_references,
      signal,
      'references',
    ).catch(() => {
      throw new DomainError(
        'domain_dependency_unavailable',
        '引用的画布节点已变化或无权读取，请重新选择。',
      );
    });
    userGoal +=
      '\n\n作者引用的画布节点（参考资料）：\n' + JSON.stringify(referenced);
  }
  const studio = domain?.studioContext;
  if (
    input.manifest.studio_context &&
    !domain &&
    !graph &&
    !field &&
    !cardOutput &&
    !(Array.isArray(storyboardTargets) && storyboardTargets.length)
  ) {
    userGoal +=
      '\n\n短剧助手回答要求：优先直接回答本轮问题，遵循用户指定的格式和篇幅。需要项目事实时先读取有权限的剧本或素材，无法读取就说明缺少什么，不编造原文、引用或任务结果。建议与已完成的操作要分开，只有收到成功回执才能声称已写入或生成。多段回复使用简短 Markdown 标题、列表和加粗，简短问题直接作答。不要暴露内部 ID 或工具参数。';
  }
  if (domain?.contract.studioPhrases && studio?.episode_id)
    userGoal += `\n工作室当前打开的分集 ID 为 ${studio.episode_id}。请按用户指定的集数检索正式原文。`;
  const toolNames = Object.keys(modelTools);
  const references = conversationReferences(input.input, toolNames);
  if (references) userGoal += '\n\n' + references;
  if (tools.imageReference?.context)
    userGoal += '\n\n' + tools.imageReference.context;
  const mediaPlanning = mediaPlanningContext(
    input.manifest.media_preferences,
    toolNames,
    tools.mediaRead,
  );
  if (tools.limit === 'canvas-draft') {
    userGoal += '\n\n本轮只处理指定的文字草稿。不得报价或发起媒体制作。';
  } else if (mediaPlanning) userGoal += '\n\n' + mediaPlanning;
  if (tools.limit === 'media-only')
    userGoal += '\n\n本轮不改动画布或提交作品。';
  if (input.manifest.project_evidence !== undefined) {
    if (graph || cardOutput || selectionRequired)
      throw new DomainError(
        'domain_contract_mismatch',
        '请在项目问答或项目审稿中使用原文引用。',
      );
    try {
      const original = await openPinnedEvidence(
        modelTools,
        input.manifest.project_evidence,
        runIdentifier(runId, 'project:read-citation'),
        signal,
      );
      userGoal += '\n\n作者选定的项目来源（证据原文）：\n' + original;
    } catch (err) {
      throw new DomainError(
        'domain_dependency_unavailable',
        err instanceof Error ? err.message : '项目原文不可读取。',
      );
    }
  }

  return {
    userGoal,
    source,
    shotChange:
      permitsCanvasWrite(tools.limit) && field && shot?.shot_id && before
        ? {node_id: shot.node_id, shot_id: shot.shot_id, field, before}
        : undefined,
    hasSelection: Boolean(selected || hasCanvasReferences || source),
  };
}
