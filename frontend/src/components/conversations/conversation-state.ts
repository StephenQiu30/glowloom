import { readSceneSurface } from "./scene-surface";
import {
  latestAttempt,
  toolActivity,
  type ToolOperation,
} from "./conversation-live";
import { isProjectID } from "@/components/projects/project";
import { modelAvailableForMode } from "@/components/generation/model-availability";
import {
  planningReferences,
  visualCapacity,
  type PlanningProblem,
} from "@/components/generation/planning-references";
import type { PromptDraft } from "@/components/generation/prompt-document";
import type { ConversationSkillPin } from "./conversation-context";

export const shotDeliveryCandidateKind = "shot_delivery";
const projectFormatLabels = new Map([
  ["fcpxml", "FCPXML"],
  ["xmeml", "XMEML"],
  ["jianying", "剪映"],
]);
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export const operationBatchCandidateKind = "operation_batch";

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

const batchParameterLabels = [
  ["aspect_ratio", "画幅", ""],
  ["resolution", "分辨率", ""],
  ["size", "尺寸", ""],
  ["duration_seconds", "时长", " 秒"],
] as const;

function batchParameterSummary(params: unknown) {
  if (!record(params)) return "";
  const details = [];
  for (const [key, label, unit] of batchParameterLabels) {
    const value = params[key];
    if (unit ? !nonNegativeInteger(value) || value === 0 : !nonBlank(value))
      continue;
    details.push(`${label} ${value}${unit}`);
  }
  if (
    !nonNegativeInteger(params.duration_seconds) &&
    nonNegativeInteger(params.duration_ms) &&
    params.duration_ms > 0
  )
    details.push(`时长 ${params.duration_ms / 1000} 秒`);
  return details.join(" · ");
}

function isTurnaroundTarget(value: unknown): value is API.TurnaroundTarget {
  return (
    record(value) &&
    isProjectID(value.entry_id) &&
    isProjectID(value.version_id) &&
    nonNegativeInteger(value.expected_revision) &&
    value.expected_revision > 0 &&
    value.expected_revision <= 2147483647 &&
    (!("look_id" in value) || isProjectID(value.look_id))
  );
}

export function readTurnaroundTargets(
  value: unknown,
): API.TurnaroundTarget[] | undefined {
  if (isTurnaroundTarget(value)) return [value];
  if (
    !Array.isArray(value) ||
    value.length < 2 ||
    value.length > 20 ||
    !value.every(isTurnaroundTarget)
  )
    return;
  if (new Set(value.map((t) => t.entry_id)).size !== value.length) return;
  return value;
}

export function readOperationBatch(proposal: unknown) {
  if (!record(proposal)) return;
  const candidate = proposal.candidate;
  if (
    !record(candidate) ||
    candidate.kind !== operationBatchCandidateKind ||
    !nonBlank(proposal.proposal_id) ||
    !nonBlank(proposal.candidate_hash) ||
    !nonBlank(candidate.batch_id) ||
    !nonNegativeInteger(candidate.canvas_revision) ||
    !nonNegativeInteger(candidate.total_micros) ||
    candidate.total_micros !== proposal.quote_micros ||
    (candidate.quote_unit !== undefined &&
      candidate.quote_unit !== "credits") ||
    (candidate.authorized_micros !== undefined &&
      candidate.quote_unit !== "credits") ||
    (candidate.authorized_micros !== undefined &&
      !nonNegativeInteger(candidate.authorized_micros)) ||
    (candidate.authorized_micros ?? candidate.total_micros) !==
      proposal.budget_micros ||
    !Array.isArray(candidate.items) ||
    !candidate.items.length
  )
    return;
  const items = [];
  const ids = new Set<string>();
  const shots = new Set<string>();
  const roles: API.TurnaroundTarget[] = [];
  const nodes = new Set<string>();
  let canvas: string | undefined;
  let sum = 0;
  let authorized = 0;
  let expires: number | undefined;
  for (const item of candidate.items) {
    if (
      !record(item) ||
      !nonBlank(item.operation_id) ||
      ids.has(item.operation_id) ||
      !nonBlank(item.model_key) ||
      !nonBlank(item.mode) ||
      !nonBlank(item.final_prompt) ||
      !nonBlank(item.price_version) ||
      !nonNegativeInteger(item.canvas_revision) ||
      !nonNegativeInteger(item.quote_micros)
    )
      return;
    if ("expires_at" in item) {
      if (!nonBlank(item.expires_at)) return;
      const stamp = Date.parse(item.expires_at);
      if (!Number.isFinite(stamp)) return;
      expires = expires === undefined ? stamp : Math.min(expires, stamp);
    }
    let shotTitle: string | undefined;
    let characterTitle: string | undefined;
    if ("character_title" in item || "character_turnaround" in item) {
      if (
        !nonBlank(item.character_title) ||
        !isTurnaroundTarget(item.character_turnaround) ||
        item.mode !== "text2image" ||
        item.canvas_revision !== candidate.canvas_revision ||
        item.node_id ||
        (item.canvas_id !== undefined &&
          (!isProjectID(item.canvas_id) ||
            (canvas && canvas !== item.canvas_id)))
      )
        return;
      if (isProjectID(item.canvas_id)) canvas = item.canvas_id;
      roles.push(item.character_turnaround);
      characterTitle = item.character_title;
    }
    if ("draft_shot_id" in item || "draft_shot_title" in item) {
      if (
        !nonBlank(item.draft_shot_id) ||
        !nonBlank(item.draft_shot_title) ||
        !nonBlank(item.canvas_id) ||
        !nonBlank(item.node_id) ||
        (canvas && canvas !== item.canvas_id) ||
        item.mode !== "text2video" ||
        !item.canvas_revision ||
        item.canvas_revision !== candidate.canvas_revision ||
        shots.has(item.draft_shot_id) ||
        nodes.has(item.node_id)
      )
        return;
      shots.add(item.draft_shot_id);
      nodes.add(item.node_id);
      canvas = item.canvas_id;
      shotTitle = item.draft_shot_title;
    }
    ids.add(item.operation_id);
    const cap =
      item.authorized_micros === undefined
        ? item.quote_micros
        : item.authorized_micros;
    if (!nonNegativeInteger(cap) || cap < item.quote_micros) return;
    sum += item.quote_micros;
    authorized += cap;
    items.push({
      authorized: cap,
      id: item.operation_id,
      model: item.model_key,
      mode: item.mode,
      prompt: item.final_prompt,
      ...(shotTitle ? { shotTitle } : {}),
      ...(characterTitle ? { characterTitle } : {}),
      parameters: batchParameterSummary(item.params),
      quote: item.quote_micros,
    });
  }
  if (
    sum !== candidate.total_micros ||
    authorized !== proposal.budget_micros ||
    (roles.length &&
      (roles.length !== items.length || !readTurnaroundTargets(roles))) ||
    (shots.size &&
      (shots.size < 2 || shots.size > 20 || shots.size !== items.length))
  )
    return;
  return {
    id: candidate.batch_id,
    items,
    total: candidate.total_micros,
    credits: candidate.quote_unit === "credits",
    authorized,
    ...(expires !== undefined ? { expires } : {}),
  };
}

export function readShotDeliveryProposal(value: unknown) {
  if (
    !record(value) ||
    value.kind !== shotDeliveryCandidateKind ||
    !record(value.input)
  )
    return;
  const input = value.input;
  if (
    typeof value.asset_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value.asset_id,
    ) ||
    typeof input.source_start_ms !== "number" ||
    !Number.isSafeInteger(input.source_start_ms) ||
    input.source_start_ms < 0 ||
    typeof input.duration_ms !== "number" ||
    !Number.isSafeInteger(input.duration_ms) ||
    input.duration_ms <= 0 ||
    typeof input.fps !== "number" ||
    !Number.isSafeInteger(input.fps) ||
    input.fps <= 0 ||
    typeof input.aspect_ratio !== "string" ||
    !input.aspect_ratio ||
    typeof input.project_format !== "string"
  )
    return;
  const format = projectFormatLabels.get(input.project_format);
  if (!format) return;
  return {
    assetID: value.asset_id,
    sourceStartMS: input.source_start_ms,
    durationMS: input.duration_ms,
    aspectRatio: input.aspect_ratio,
    fps: input.fps,
    format,
  };
}

export function isVersionedSkill(
  skill: API.SkillVersion,
): skill is API.SkillVersion & ConversationSkillPin {
  return Boolean(skill.skill_id && skill.version && skill.resource_hash);
}

export function isSameSkillVersion(
  a: ConversationSkillPin,
  b: ConversationSkillPin,
) {
  return (
    a.skill_id === b.skill_id &&
    a.version === b.version &&
    a.resource_hash === b.resource_hash &&
    a.builtin_name === b.builtin_name
  );
}

export function selectSkillVersion(
  pins: ConversationSkillPin[],
  {
    skill_id,
    version,
    resource_hash,
    builtin_name,
    role,
  }: ConversationSkillPin,
) {
  return [
    ...pins.filter((pin) => !role && !pin.role && pin.skill_id !== skill_id),
    {
      skill_id,
      version,
      resource_hash,
      ...(builtin_name ? { builtin_name } : {}),
      ...(role ? { role } : {}),
    },
  ];
}

export function skillManifest(pins: readonly ConversationSkillPin[]) {
  const skills = [];
  const builtin = [];
  for (const { skill_id, version, resource_hash, builtin_name } of pins) {
    if (builtin_name) {
      builtin.push({ name: builtin_name, digest: resource_hash });
    } else {
      skills.push({ skill_id, version, resource_hash });
    }
  }
  return { skills, ...(builtin.length ? { builtin_skills: builtin } : {}) };
}

// A historical pin may point to a superseded version. Never replace it with
// an identically named method from the current catalog.
export function requestedSkills(
  manifest: unknown,
  catalog: readonly API.SkillVersion[],
) {
  if (!record(manifest)) return [];
  const builtins: unknown[] = Array.isArray(manifest.builtin_skills)
    ? manifest.builtin_skills
    : [];
  const custom: unknown[] = Array.isArray(manifest.skills)
    ? manifest.skills
    : [];
  return catalog.filter((skill) => {
    if (!skill.name || !skill.resource_hash) return false;
    return skill.builtin_name
      ? builtins.some(
          (pin) =>
            record(pin) &&
            pin.name === skill.builtin_name &&
            pin.digest === skill.resource_hash,
        )
      : isVersionedSkill(skill) &&
          custom.some(
            (pin) =>
              record(pin) &&
              pin.skill_id === skill.skill_id &&
              pin.version === skill.version &&
              pin.resource_hash === skill.resource_hash,
          );
  });
}

export interface SourceSegment {
  asset_id: string;
  revision: number;
  episode: number;
  start_ms: number;
  end_ms: number;
}

export function segmentMatchesDraft(
  segment: SourceSegment,
  draft: PromptDraft,
) {
  const ref = draft.references[0];
  return (
    draft.references.length === 1 &&
    ref?.mediaKind === "video" &&
    ref.source.kind === "media" &&
    ref.source.sourceId === segment.asset_id &&
    ref.source.sourceVersion === String(segment.revision)
  );
}

export interface SubmitCheck {
  draft: PromptDraft;
  planningModel?: API.ModelResponse;
  models?: readonly API.ModelResponse[];
  authorized: boolean;
  busy: boolean;
  active: boolean;
}
export function isApprovalOutcomeUnknown(state: API.AgentState) {
  return (
    state.status === "failed" &&
    (("error_code" in state &&
      state.error_code === "execution_outcome_unknown") ||
      state.failure?.code === "execution_outcome_unknown")
  );
}
export const terminalStatuses = new Set([
  "completed",
  "failed",
  "stopped",
  "cancelled",
  "rejected",
]);
// Live streams can publish the failure before the next state snapshot.
// Stored state is authoritative when both copies are present.
export function runFailure({ state, events }: API.RunSnapshot) {
  if (state.status !== "failed") return;
  const event = events?.findLast((e) => e.event_type === "run.failed")?.payload;
  const code =
    state.failure?.code ??
    ("error_code" in state ? state.error_code : undefined) ??
    event?.code;
  return {
    code: typeof code === "string" ? code : undefined,
    reason: event?.reason,
    input_issue: event?.input_issue,
  };
}

export function canRegenerateConversationRun(run: API.RunSnapshot) {
  const { state } = run;
  // A completed flow can be reused only with a fresh, explicit Canvas pin.
  if (
    run.manifest?.creation_flow ||
    state.failure?.code === "agent_budget_exceeded" ||
    ("error_code" in state && state.error_code === "agent_budget_exceeded")
  )
    return false;
  if (!terminalStatuses.has(state.status) || isApprovalOutcomeUnknown(state))
    return false;
  if (state.status !== "completed") {
    if (
      state.failure?.code === "operation_not_admitted" ||
      ("error_code" in state &&
        state.error_code === "operation_not_admitted") ||
      state.failure?.code === "plan_step_write_receipt_unconfirmed" ||
      ("error_code" in state &&
        state.error_code === "plan_step_write_receipt_unconfirmed")
    )
      return false;
    return !run.events?.some(({ event_type, payload }) => {
      if (
        (event_type !== "run.failed" && event_type !== "run.cancelled") ||
        !record(payload)
      )
        return false;
      const delivery = payload.partial_delivery;
      return (
        record(delivery) &&
        [delivery.confirmed_writes, delivery.unconfirmed_writes].some(
          (count) => nonNegativeInteger(count) && count > 0,
        )
      );
    });
  }
  if (
    "workflow_run_id" in state &&
    state.workflow_run_id === `temporal:${run.root_run_id}`
  )
    return false;
  return !run.events?.some(
    ({ event_type, payload }) =>
      event_type === "run.completed" &&
      record(payload) &&
      nonBlank(payload.decision_id) &&
      // An identified order may still be missing its billing receipt.
      // Suppress a replay without treating the incomplete receipt as paid.
      (nonBlank(payload.operation_id) ||
        (nonBlank(payload.batch_id) &&
          nonNegativeInteger(payload.confirmed_count) &&
          payload.confirmed_count > 0)),
  );
}
export function draftText(draft: PromptDraft) {
  return draft.document.content
    .map((p) =>
      (p.content ?? [])
        .map((n) =>
          n.type === "text"
            ? n.text
            : n.type === "canvasNode"
              ? `@${n.attrs.title}`
              : n.type === "hardBreak"
                ? "\n"
                : "",
        )
        .join(""),
    )
    .join("\n");
}

export function planningModelAvailable(model: API.ModelResponse) {
  return Boolean(
    model.key &&
    model.current_version?.id &&
    model.current_price?.id &&
    model.capability === "text.generate" &&
    modelAvailableForMode(model, "text_to_text"),
  );
}

// Keep the project's order among compatible releases. Offer attachments
// supported by an available planner even before those files join the draft.
export function automaticPlanningModel(
  models: readonly API.ModelResponse[],
  draft: PromptDraft,
  preferTools = false,
) {
  const { visuals } = planningReferences(draft.references);
  let model: API.ModelResponse | undefined;
  let referenceModel: API.ModelResponse | undefined;
  for (const candidate of models) {
    if (!planningModelAvailable(candidate)) continue;
    const capacity = visualCapacity(candidate);
    if (
      capacity >= visuals &&
      (!model ||
        (preferTools &&
          !model.current_version?.supports_pi_tools &&
          candidate.current_version?.supports_pi_tools))
    )
      model = candidate;
    if (!referenceModel || capacity > visualCapacity(referenceModel))
      referenceModel = candidate;
  }
  // Keep the reason for an oversized draft visible and block it at submission.
  return { model: model ?? referenceModel, referenceModel };
}

export function canSubmitConversation({
  draft,
  planningModel: model,
  models,
  authorized,
  busy,
  active,
}: SubmitCheck): {
  allowed: boolean;
  reason?: string;
  referenceProblem?: PlanningProblem;
} {
  const blocked = (reason: string) => ({ allowed: false, reason });
  if (!authorized) return blocked("需要当前创作空间的发送权限");
  if (busy) return blocked("正在核对本次提交");
  if (active) return blocked("请先完成或停止当前创作");
  if (!model || !planningModelAvailable(model))
    return blocked("请选择可用的规划模型");
  const references = planningReferences(draft.references);
  const referenceProblem = references.problem(
    model,
    models?.filter(planningModelAvailable),
  );
  if (referenceProblem)
    return { ...blocked(referenceProblem.reason), referenceProblem };
  if (!draftText(draft).trim() && !references.hasContent)
    return blocked("输入新要求，或添加可用的参考素材");
  return { allowed: true };
}
export function compareCursor(left: string, right: string) {
  const [a = "0", b = "0"] = left.split(":"),
    [c = "0", d = "0"] = right.split(":");
  if (BigInt(a) !== BigInt(c)) return BigInt(a) < BigInt(c) ? -1 : 1;
  return Number(b) - Number(d);
}
export function mergeMessages(
  existing: API.PublicMessage[],
  incoming: API.PublicMessage[],
): API.PublicMessage[] {
  const parts = new Map<string, API.PublicMessage>();
  for (const part of [...existing, ...incoming])
    parts.set(`${part.run_id}:${part.message_id}:${part.part_index}`, part);
  return [...parts.values()].sort(
    (a, b) =>
      compareCursor(a.sequence, b.sequence) || a.part_index - b.part_index,
  );
}
export interface ConversationCanvasSceneSync {
  frameAll?: boolean;
  storyboard?: { id: string; shotID: string; title: string }[];
  ui?: ReturnType<typeof readSceneSurface>;
  focusRequest?: string;
  canvasId: string;
  focusNodeId?: string;
  createdNodeIds: string[];
  createdCount: number;
}
// Only a committed delivery can address a live shot. Never infer a target
// from assistant prose or a similarly named text node.
export function readStoryboardDelivery(
  value: unknown,
): ConversationCanvasSceneSync | undefined {
  if (
    !record(value) ||
    !isProjectID(value.canvas_id) ||
    (value.status !== "written" && value.status !== "reused") ||
    typeof value.content_revision !== "string" ||
    !/^[1-9]\d*$/.test(value.content_revision) ||
    !Array.isArray(value.nodes) ||
    !value.nodes.length ||
    value.nodes.length > 100
  )
    return;
  const ids = new Set<string>();
  const shots = new Set<string>();
  const storyboard = [];
  for (const entry of value.nodes) {
    if (
      !record(entry) ||
      entry.kind !== "shot" ||
      entry.position !== storyboard.length ||
      !isProjectID(entry.node_id) ||
      !isProjectID(entry.shot_id) ||
      typeof entry.title !== "string" ||
      !entry.title.trim() ||
      ids.has(entry.node_id) ||
      shots.has(entry.shot_id)
    )
      return;
    ids.add(entry.node_id);
    shots.add(entry.shot_id);
    storyboard.push({
      id: entry.node_id,
      shotID: entry.shot_id,
      title: entry.title,
    });
  }
  return {
    canvasId: value.canvas_id,
    focusNodeId: storyboard[0].id,
    createdCount: storyboard.length,
    createdNodeIds: [...ids],
    storyboard,
  };
}
export function readCanvasSceneApplied(
  data: Record<string, unknown>,
): ConversationCanvasSceneSync | undefined {
  if (typeof data.canvas_id !== "string" || !data.canvas_id) return undefined;
  const createdNodeIds = Array.isArray(data.created_node_ids)
    ? data.created_node_ids.filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      )
    : [];
  const focusNodeId =
    typeof data.focus_node_id === "string" && data.focus_node_id
      ? data.focus_node_id
      : createdNodeIds[0];
  const createdCount =
    typeof data.created_count === "number" &&
    Number.isSafeInteger(data.created_count) &&
    data.created_count >= 0
      ? data.created_count
      : createdNodeIds.length;
  return {
    ui: readSceneSurface(data),
    canvasId: data.canvas_id,
    ...(focusNodeId ? { focusNodeId } : {}),
    createdNodeIds,
    createdCount,
  };
}
export interface ConversationStreamingTool {
  id: string;
  stage?: "executing" | "checking" | "delegating";
  name: string;
}
export interface ConversationStreamingDelegation {
  id: string;
  expertId: string;
  role: string;
}
export interface ConversationStreamingState {
  reasoningActive: boolean;
  reasoningMessageId?: string;
  messages: {
    id: string;
    order?: number;
    blocks: string[];
    tools?: ToolOperation[];
  }[];
  activeTools: ConversationStreamingTool[];
  completedActivities?: string[];
  // Counts only observed, successful host reads. A read is not an episode.
  sourceActivity?: { searches: number; reads: number };
  activeDelegations: ConversationStreamingDelegation[];
}
type StreamingMessage = ConversationStreamingState["messages"][number];

// New live words may arrive before replay of an earlier tool or message.
// Insert new slots in model order, leaving existing slots and older streams
// without order metadata in place.
function placeMessage(
  messages: StreamingMessage[],
  index: number,
  message: StreamingMessage,
  order: unknown,
) {
  if (index >= 0) {
    messages[index] = message;
    return;
  }
  if (!nonNegativeInteger(order)) {
    messages.push(message);
    return;
  }
  const next = messages.findIndex(
    (m) => m.order !== undefined && m.order > order,
  );
  messages.splice(next < 0 ? messages.length : next, 0, { ...message, order });
}

function rememberCompletion(base: ConversationStreamingState, id: string) {
  if (base.completedActivities?.includes(id)) return base;
  return {
    ...base,
    completedActivities: [...(base.completedActivities ?? []).slice(-255), id],
  };
}

function endReasoning(base: ConversationStreamingState, messageId: unknown) {
  if (
    !base.reasoningActive ||
    (base.reasoningMessageId && base.reasoningMessageId !== messageId)
  )
    return base;
  return { ...base, reasoningActive: false, reasoningMessageId: undefined };
}

export function applyStreamingEvent(
  current: ConversationStreamingState | undefined,
  eventName: string,
  data: Record<string, unknown>,
): ConversationStreamingState | undefined {
  const base: ConversationStreamingState = current ?? {
    reasoningActive: false,
    messages: [],
    activeTools: [],
    activeDelegations: [],
  };
  switch (eventName) {
    // Only the root phase boundary drives the indicator. Neither a delegated
    // draft nor the text of a reasoning delta is part of the transcript.
    case "assistant.reasoning.start":
      if (data.delegation_id) return base;
      return {
        ...base,
        reasoningActive: true,
        reasoningMessageId: nonBlank(data.message_id)
          ? data.message_id
          : undefined,
      };
    case "assistant.reasoning.delta":
      return base;
    case "assistant.reasoning.end":
      return data.delegation_id ? base : endReasoning(base, data.message_id);
    case "assistant.text.delta": {
      if (data.delegation_id) return base;
      const { message_id: id, content_index: index, offset, delta } = data;
      if (
        !nonBlank(id) ||
        !nonNegativeInteger(index) ||
        index > 1024 ||
        !nonNegativeInteger(offset) ||
        typeof delta !== "string" ||
        !delta
      )
        return;
      const messages = [...base.messages];
      const i = messages.findIndex((item) => item.id === id);
      const blocks = [...(messages[i]?.blocks ?? [])];
      let prefix = blocks[index] ?? "";
      // A new tab or route can subscribe after offset zero. Recover only
      // a complete public UTF-16 prefix extending the exact same block.
      if (data.replay === true) {
        if (
          offset !== 0 ||
          delta.length > 65536 ||
          delta.length <= prefix.length ||
          !delta.startsWith(prefix)
        )
          return base;
        prefix = "";
      } else if (prefix.length !== offset) {
        if (
          offset < prefix.length ||
          offset > 1024 ||
          typeof data.prefix !== "string" ||
          data.prefix.length !== offset ||
          !data.prefix.startsWith(prefix)
        )
          return base;
        prefix = data.prefix;
      }
      blocks[index] = prefix + delta;
      placeMessage(
        messages,
        i,
        { ...messages[i], id, blocks },
        data.message_order,
      );
      return { ...endReasoning(base, id), messages };
    }
    case "tool.started":
    case "tool.progress":
    case "tool.completed": {
      if (!nonBlank(data.tool_call_id)) return;
      const id = JSON.stringify([
        data.attempt,
        data.message_id,
        data.delegation_id,
        data.tool_call_id,
      ]);
      if (base.completedActivities?.includes(id)) return base;
      // Keep the public tool result in its own message slot between the live
      // start and the committed pi_turns snapshot. No arguments or body.
      const next = data.delegation_id
        ? base
        : endReasoning(base, data.message_id);
      const activeTools = [...base.activeTools];
      const i = activeTools.findIndex((item) => item.id === id);
      const messages = [...base.messages];
      if (
        !data.delegation_id &&
        nonBlank(data.message_id) &&
        (i >= 0 || nonBlank(data.tool_name))
      ) {
        const index = messages.findIndex((item) => item.id === data.message_id);
        const message = messages[index] ?? { id: data.message_id, blocks: [] };
        const tools = [...(message.tools ?? [])];
        if (
          eventName === "tool.completed" &&
          typeof data.is_error === "boolean"
        )
          tools.push({
            label:
              toolActivity(data.tool_name ?? activeTools[i]?.name) ??
              "工具调用",
            failed: data.is_error,
          });
        placeMessage(
          messages,
          index,
          { ...message, tools },
          data.message_order,
        );
      }
      if (eventName === "tool.completed") {
        if (i >= 0) activeTools.splice(i, 1);
        const updated = { ...next, messages, activeTools };
        if (
          !data.message_id &&
          !data.delegation_id &&
          data.is_error === false &&
          (data.tool_name === "read_project_evidence" ||
            data.tool_name === "search_project_evidence")
        ) {
          const counts = {
            ...(base.sourceActivity ?? { searches: 0, reads: 0 }),
          };
          if (data.tool_name === "read_project_evidence") counts.reads++;
          else counts.searches++;
          updated.sourceActivity = counts;
        }
        return rememberCompletion(updated, id);
      }
      if (i < 0) {
        if (!nonBlank(data.tool_name)) return base;
        activeTools.push({ id, name: data.tool_name });
      }
      if (eventName === "tool.progress") {
        const stage = data.stage;
        if (
          stage !== "executing" &&
          stage !== "checking" &&
          stage !== "delegating"
        )
          return base;
        const position = i < 0 ? activeTools.length - 1 : i;
        const item = activeTools[position]!;
        if (item.stage === "checking" || item.stage === stage) return base;
        activeTools[position] = { ...item, stage };
      }
      return { ...next, messages, activeTools };
    }
    case "delegation.started": {
      if (
        typeof data.delegation_id !== "string" ||
        !data.delegation_id ||
        typeof data.role !== "string" ||
        !data.role
      )
        return undefined;
      if (
        base.completedActivities?.includes("expert:" + data.delegation_id) ||
        base.activeDelegations.some((item) => item.id === data.delegation_id)
      )
        return base;
      return {
        ...base,
        activeDelegations: [
          ...base.activeDelegations,
          {
            id: data.delegation_id,
            expertId: typeof data.expert_id === "string" ? data.expert_id : "",
            role: data.role,
          },
        ],
      };
    }
    case "delegation.completed": {
      if (typeof data.delegation_id !== "string" || !data.delegation_id)
        return undefined;
      return {
        ...rememberCompletion(base, "expert:" + data.delegation_id),
        activeDelegations: base.activeDelegations.filter(
          (item) => item.id !== data.delegation_id,
        ),
      };
    }
    default:
      return undefined;
  }
}
export interface ConversationMemoryUpdate {
  action: "saved" | "deleted";
  preference: {
    id: string;
    scope: "actor" | "project";
    updated_at?: string;
    pref_key: string;
    pref_value: string;
  };
}

export function readMemoryUpdate(
  value: unknown,
): ConversationMemoryUpdate | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const raw = value as Record<string, unknown>;
  const action =
    raw.action === "saved" || raw.action === "deleted" ? raw.action : undefined;
  const pref = raw.preference;
  if (!action || !pref || typeof pref !== "object" || Array.isArray(pref))
    return undefined;
  const p = pref as Record<string, unknown>;
  if (
    typeof p.id !== "string" ||
    !p.id ||
    (p.scope !== "actor" && p.scope !== "project") ||
    typeof p.pref_key !== "string" ||
    !p.pref_key ||
    typeof p.pref_value !== "string"
  ) {
    return undefined;
  }
  return {
    action,
    preference: {
      id: p.id,
      scope: p.scope,
      ...(typeof p.updated_at === "string" &&
      Number.isFinite(Date.parse(p.updated_at))
        ? { updated_at: p.updated_at }
        : {}),
      pref_key: p.pref_key,
      pref_value: p.pref_value,
    },
  };
}

export function readMemoryUpdates(value: unknown): ConversationMemoryUpdate[] {
  if (!Array.isArray(value)) return [];
  const out: ConversationMemoryUpdate[] = [];
  for (const item of value) {
    const parsed = readMemoryUpdate(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

export type ConversationTaskPlanStepStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "skipped";

export interface ConversationTaskPlanStep {
  step_id: string;
  title: string;
  kind: string;
  role: string;
  depends_on: string[];
  status: ConversationTaskPlanStepStatus;
  output_summary?: string;
  error_code?: string;
  duration_ms?: number;
}

export interface ConversationTaskPlan {
  plan_id: string;
  version: number;
  replan_count: number;
  steps: ConversationTaskPlanStep[];
}

const taskPlanStepStatuses = new Set<ConversationTaskPlanStepStatus>([
  "pending",
  "running",
  "waiting_approval",
  "completed",
  "failed",
  "skipped",
]);

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string =>
      typeof item === "string" && item.trim().length > 0,
  );
}

function readTaskPlanStep(
  value: unknown,
): ConversationTaskPlanStep | undefined {
  if (!record(value)) return undefined;
  if (!nonBlank(value.step_id) || !nonBlank(value.title)) return undefined;
  const status =
    typeof value.status === "string" &&
    taskPlanStepStatuses.has(value.status as ConversationTaskPlanStepStatus)
      ? (value.status as ConversationTaskPlanStepStatus)
      : "pending";
  return {
    step_id: value.step_id,
    title: value.title,
    kind: nonBlank(value.kind) ? value.kind : "draft",
    role: nonBlank(value.role) ? value.role : "producer",
    depends_on: readStringList(value.depends_on),
    status,
    ...(nonBlank(value.output_summary)
      ? { output_summary: value.output_summary }
      : {}),
    ...(nonBlank(value.error_code) ? { error_code: value.error_code } : {}),
    ...(typeof value.duration_ms === "number" &&
    Number.isFinite(value.duration_ms) &&
    value.duration_ms >= 0
      ? { duration_ms: value.duration_ms }
      : {}),
  };
}

export function readTaskPlan(value: unknown): ConversationTaskPlan | undefined {
  if (!record(value)) return undefined;
  if (!nonBlank(value.plan_id) || !Array.isArray(value.steps)) return undefined;
  const steps = value.steps
    .map((item) => readTaskPlanStep(item))
    .filter((item): item is ConversationTaskPlanStep => item !== undefined);
  if (!steps.length) return undefined;
  return {
    plan_id: value.plan_id,
    version:
      typeof value.version === "number" &&
      Number.isSafeInteger(value.version) &&
      value.version >= 1
        ? value.version
        : 1,
    replan_count:
      typeof value.replan_count === "number" &&
      Number.isSafeInteger(value.replan_count) &&
      value.replan_count >= 0
        ? value.replan_count
        : 0,
    steps,
  };
}

export function applyPlanStepUpdate(
  current: ConversationTaskPlan | undefined,
  value: unknown,
): ConversationTaskPlan | undefined {
  if (!current || !record(value)) return current;
  if (
    !nonBlank(value.plan_id) ||
    value.plan_id !== current.plan_id ||
    (value.version !== undefined && value.version !== current.version) ||
    !nonBlank(value.step_id) ||
    typeof value.status !== "string" ||
    !taskPlanStepStatuses.has(value.status as ConversationTaskPlanStepStatus)
  ) {
    return current;
  }
  const nextStatus = value.status as ConversationTaskPlanStepStatus;
  let changed = false;
  const nextSteps = current.steps.map((step) => {
    if (step.step_id !== value.step_id) return step;
    changed = true;
    return {
      ...step,
      ...(nonBlank(value.title) ? { title: value.title } : {}),
      status: nextStatus,
      ...(nonBlank(value.output_summary)
        ? { output_summary: value.output_summary }
        : {}),
      ...(nonBlank(value.error_code) ? { error_code: value.error_code } : {}),
      ...(typeof value.duration_ms === "number" &&
      Number.isFinite(value.duration_ms) &&
      value.duration_ms >= 0
        ? { duration_ms: value.duration_ms }
        : {}),
    };
  });
  if (!changed) return current;
  return {
    ...current,
    version:
      typeof value.version === "number" &&
      Number.isSafeInteger(value.version) &&
      value.version >= current.version
        ? value.version
        : current.version,
    steps: nextSteps,
  };
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readCompletedOperationIds(payload: unknown): string[] {
  if (!record(payload)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    if (
      typeof value === "string" &&
      uuidPattern.test(value) &&
      !seen.has(value)
    ) {
      seen.add(value);
      ids.push(value);
    }
  };
  add(payload.operation_id);
  if (Array.isArray(payload.items)) {
    for (const item of payload.items) {
      if (record(item)) add(item.operation_id);
    }
  }
  return ids;
}

// Legacy confirmations can be in transport order. Show positions only when
// the approval and the receipt prove identical membership and amount.
export function orderedBatchOperationIds(
  receipt: unknown,
  proposal: unknown,
): string[] | undefined {
  const batch = readOperationBatch(proposal);
  if (
    !batch ||
    !record(receipt) ||
    receipt.batch_id !== batch.id ||
    receipt.confirmed_count !== batch.items.length ||
    receipt.quote_total_micros !== batch.total ||
    !Array.isArray(receipt.items) ||
    receipt.items.length !== batch.items.length
  )
    return;
  const remaining = new Set(batch.items.map((item) => item.id));
  for (const item of receipt.items) {
    if (
      !record(item) ||
      !nonBlank(item.operation_id) ||
      !uuidPattern.test(item.operation_id) ||
      item.reservation_id !== item.operation_id ||
      !remaining.delete(item.operation_id)
    )
      return;
  }
  return batch.items.map((item) => item.id);
}

export interface ConversationRun {
  snapshot: API.RunSnapshot;
  messages: API.PublicMessage[];
  older?: { before: string; through: string };
  streaming?: ConversationStreamingState;
  // Local, uncommitted prose. Never use for quoting or future model context.
  interruptedMessages?: ConversationStreamingState["messages"];
  lastCanvasScene?: ConversationCanvasSceneSync;
  memoryUpdates?: ConversationMemoryUpdate[];
  taskPlan?: ConversationTaskPlan;
}
export function evidenceHidden(snapshot: API.RunSnapshot) {
  return (
    snapshot.history_incomplete === true &&
    snapshot.state.failure?.code === "project_evidence_changed"
  );
}
export function explicitlyStopped(snapshot: API.RunSnapshot) {
  return (
    snapshot.state.status === "cancelled" &&
    snapshot.events?.findLast((event) => event.event_type === "run.cancelled")
      ?.payload.action === "stop"
  );
}
export function mergeRun(
  current: ConversationRun | undefined,
  incoming: API.RunSnapshot,
  resetHistory = false,
): ConversationRun {
  if (evidenceHidden(incoming)) return { snapshot: incoming, messages: [] };
  // A late pre-revocation page cannot restore the hidden text in this view.
  if (current && evidenceHidden(current.snapshot)) return current;
  const page = incoming.messages_page;
  const lastKnown = current?.messages.at(-1);
  const firstIncoming = page.items[0];
  const gap =
    !!firstIncoming &&
    (!lastKnown ||
      compareCursor(firstIncoming.sequence, lastKnown.sequence) > 0 ||
      (firstIncoming.sequence === lastKnown.sequence &&
        firstIncoming.part_index > lastKnown.part_index + 1));
  const fresh =
    !current ||
    compareCursor(incoming.snapshot_cursor, current.snapshot.snapshot_cursor) >=
      0;
  const older =
    !current || resetHistory || (fresh && gap)
      ? page.next_cursor
        ? { before: page.next_cursor, through: page.through }
        : resetHistory
          ? undefined
          : current?.older
      : current.older;
  const state =
    current &&
    (!fresh ||
      current.snapshot.state.execution_revision >
        incoming.state.execution_revision)
      ? current.snapshot.state
      : incoming.state;
  let taskPlan = current?.taskPlan;
  let lastCanvasScene = current?.lastCanvasScene;
  if (fresh) {
    for (const { event_type, payload } of incoming.events ?? []) {
      if (event_type === "canvas.scene.applied") {
        lastCanvasScene = readCanvasSceneApplied(payload) ?? lastCanvasScene;
      } else if (event_type === "plan.step.updated") {
        taskPlan = applyPlanStepUpdate(taskPlan, payload);
      } else if (
        event_type === "plan.created" ||
        event_type === "run.completed" ||
        event_type === "run.failed" ||
        event_type === "run.cancelled"
      ) {
        if (event_type === "run.completed")
          lastCanvasScene =
            readStoryboardDelivery(payload.canvas_draft) ?? lastCanvasScene;
        const snapshot = readTaskPlan(
          event_type === "plan.created" ? payload : payload.task_plan,
        );
        if (
          snapshot &&
          (!taskPlan ||
            (snapshot.plan_id === taskPlan.plan_id &&
              snapshot.version >= taskPlan.version))
        )
          taskPlan = snapshot;
      }
    }
  }
  // A summary is not a replacement for a live answer. Ignore older pages
  // when deciding whether the current preview still belongs to this run.
  const attempt =
    fresh && current?.streaming ? latestAttempt(incoming) : undefined;
  const keepStreaming =
    !terminalStatuses.has(state.status) &&
    (!attempt || attempt === latestAttempt(current?.snapshot)) &&
    (!fresh || !page.items.some((item) => item.kind === "assistant"))
      ? current?.streaming
      : undefined;
  const snapshot = { ...(fresh ? incoming : current.snapshot), state };
  const messages = mergeMessages(current?.messages ?? [], page.items);
  const interruptedMessages =
    current &&
    explicitlyStopped(snapshot) &&
    snapshot.execution_available &&
    !snapshot.history_incomplete &&
    snapshot.root_run_id === current.snapshot.root_run_id &&
    latestAttempt(snapshot) === latestAttempt(current.snapshot) &&
    !messages.some((part) => part.kind === "assistant")
      ? (current.interruptedMessages ??
        current.streaming?.messages.filter(
          (message) => !message.tools?.length && message.blocks.some(Boolean),
        ))
      : undefined;
  return {
    snapshot,
    messages,
    ...(older ? { older } : {}),
    ...(keepStreaming ? { streaming: keepStreaming } : {}),
    ...(interruptedMessages?.length ? { interruptedMessages } : {}),
    ...(lastCanvasScene ? { lastCanvasScene } : {}),
    ...(current?.memoryUpdates?.length
      ? { memoryUpdates: current.memoryUpdates }
      : {}),
    ...(taskPlan ? { taskPlan } : {}),
  };
}
export function readMessageParts(
  value: unknown,
  runID: string,
): API.PublicMessage[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is API.PublicMessage =>
      !!item &&
      typeof item === "object" &&
      item.run_id === runID &&
      typeof item.message_id === "string" &&
      typeof item.content === "string" &&
      typeof item.sequence === "string" &&
      /^\d+:\d+$/.test(item.sequence) &&
      Number.isSafeInteger(item.part_index) &&
      item.part_index >= 0 &&
      typeof item.kind === "string",
  );
}
