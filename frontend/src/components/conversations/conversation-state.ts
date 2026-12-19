import { modelAvailableForMode } from "@/components/generation/model-availability";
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
    candidate.total_micros !== proposal.budget_micros ||
    !Array.isArray(candidate.items) ||
    !candidate.items.length
  )
    return;
  const items = [];
  const ids = new Set<string>();
  let sum = 0;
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
    ids.add(item.operation_id);
    sum += item.quote_micros;
    items.push({
      id: item.operation_id,
      model: item.model_key,
      mode: item.mode,
      prompt: item.final_prompt,
      parameters: batchParameterSummary(item.params),
      quote: item.quote_micros,
    });
  }
  if (sum !== candidate.total_micros) return;
  return { id: candidate.batch_id, items, total: candidate.total_micros };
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

export function runBuiltinSkillLabels(
  manifest: unknown,
  catalog: readonly API.SkillVersion[],
) {
  if (!record(manifest) || !Array.isArray(manifest.builtin_skills)) return [];
  return manifest.builtin_skills.flatMap((pin) => {
    if (!record(pin) || typeof pin.name !== "string") return [];
    const name = catalog.find((skill) => skill.builtin_name === pin.name)?.name;
    return name ? [name] : [];
  });
}

export interface SubmitCheck {
  draft: PromptDraft;
  planningModel?: API.ModelResponse;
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
export function canRegenerateConversationRun(run: API.RunSnapshot) {
  const { state } = run;
  if (!terminalStatuses.has(state.status) || isApprovalOutcomeUnknown(state))
    return false;
  if (state.status !== "completed") {
    if (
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
      ((nonBlank(payload.operation_id) && nonBlank(payload.reservation_id)) ||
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
export function canSubmitConversation({
  draft,
  planningModel: model,
  authorized,
  busy,
  active,
}: SubmitCheck): { allowed: boolean; reason?: string } {
  const blocked = (reason: string) => ({ allowed: false, reason });
  if (!authorized) return blocked("需要当前创作空间的发送权限");
  if (busy) return blocked("正在核对本次提交");
  if (active) return blocked("请先完成或停止当前创作");
  if (
    !model ||
    model.capability !== "text.generate" ||
    !modelAvailableForMode(model, "text_to_text") ||
    !model.current_version?.id ||
    !model.current_price?.id
  )
    return blocked("请选择可用的规划模型");
  let media = 0,
    visuals = 0,
    subjectText = false;
  const counts: Record<string, number> = {};
  const roles: unknown = model.current_version.limits?.roles;
  for (const ref of draft.references) {
    if (ref.source.kind === "pending_upload")
      return blocked("等待参考上传完成，或移除待上传项");
    const pins =
      ref.source.kind === "media"
        ? [{ mediaKind: ref.mediaKind }]
        : ref.source.media;
    if (ref.source.kind !== "media" && ref.source.description.trim())
      subjectText = true;
    for (const pin of pins) {
      counts[pin.mediaKind] = (counts[pin.mediaKind] ?? 0) + 1;
      media++;
      if (!["image", "video", "document"].includes(pin.mediaKind))
        return blocked("当前规划模型不支持这份参考，请更换模型或调整素材");
      if (counts[pin.mediaKind]! > 30)
        return blocked("每次最多读取30张图片、30个视频和30份文档");
      visuals +=
        pin.mediaKind === "video" ? 3 : pin.mediaKind === "image" ? 1 : 0;
    }
  }
  if (visuals > 0) {
    const raw =
      roles && typeof roles === "object"
        ? (roles as Record<string, unknown>).reference_image
        : undefined;
    const limit =
      raw && typeof raw === "object"
        ? (raw as { types?: unknown; max_count?: unknown })
        : undefined;
    if (
      !model.input_roles?.includes("reference_image") ||
      !limit ||
      !Array.isArray(limit.types) ||
      !limit.types.includes("image") ||
      typeof limit.max_count !== "number" ||
      visuals > limit.max_count
    )
      return blocked(
        "当前规划模型不能读取全部参考画面（每视频抽取3帧），请减少素材或更换模型",
      );
  }
  if (!draftText(draft).trim() && !media && !subjectText)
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
  canvasId: string;
  focusNodeId?: string;
  createdNodeIds: string[];
  createdCount: number;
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
    canvasId: data.canvas_id,
    ...(focusNodeId ? { focusNodeId } : {}),
    createdNodeIds,
    createdCount,
  };
}
export interface ConversationStreamingTool {
  id: string;
  name: string;
}
export interface ConversationStreamingDelegation {
  id: string;
  expertId: string;
  role: string;
}
export interface ConversationStreamingState {
  reasoning: string;
  reasoningActive: boolean;
  text: string;
  activeTools: ConversationStreamingTool[];
  activeDelegations: ConversationStreamingDelegation[];
}
export function applyStreamingEvent(
  current: ConversationStreamingState | undefined,
  eventName: string,
  data: Record<string, unknown>,
): ConversationStreamingState | undefined {
  const base: ConversationStreamingState = current ?? {
    reasoning: "",
    reasoningActive: false,
    text: "",
    activeTools: [],
    activeDelegations: [],
  };
  switch (eventName) {
    case "assistant.reasoning.start": {
      const prefix =
        base.reasoning.length > 0 && !base.reasoning.endsWith("\n")
          ? "\n\n"
          : "";
      return {
        ...base,
        reasoning: prefix ? `${base.reasoning}${prefix}` : base.reasoning,
        reasoningActive: true,
      };
    }
    case "assistant.reasoning.delta":
      if (typeof data.delta !== "string" || !data.delta) return undefined;
      return {
        ...base,
        reasoning: `${base.reasoning}${data.delta}`,
        reasoningActive: true,
      };
    case "assistant.reasoning.end":
      return { ...base, reasoningActive: false };
    case "assistant.text.delta":
      if (typeof data.delta !== "string" || !data.delta) return undefined;
      return { ...base, text: `${base.text}${data.delta}` };
    case "tool.started": {
      if (
        typeof data.tool_call_id !== "string" ||
        !data.tool_call_id ||
        typeof data.tool_name !== "string" ||
        !data.tool_name
      )
        return undefined;
      if (base.activeTools.some((item) => item.id === data.tool_call_id))
        return base;
      return {
        ...base,
        activeTools: [
          ...base.activeTools,
          { id: data.tool_call_id, name: data.tool_name },
        ],
      };
    }
    case "tool.completed": {
      if (typeof data.tool_call_id !== "string" || !data.tool_call_id)
        return undefined;
      return {
        ...base,
        activeTools: base.activeTools.filter(
          (item) => item.id !== data.tool_call_id,
        ),
      };
    }
    case "delegation.started": {
      if (
        typeof data.delegation_id !== "string" ||
        !data.delegation_id ||
        typeof data.role !== "string" ||
        !data.role
      )
        return undefined;
      if (base.activeDelegations.some((item) => item.id === data.delegation_id))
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
        ...base,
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

export interface ConversationIntentSummary {
  primary_domain: string;
  secondary_domains: string[];
  complexity: "direct" | "tool_loop" | "planned_dag";
  confidence: number;
  source: "explicit" | "rule" | "llm" | "fallback";
  recommended_skills: string[];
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

export function readIntentClassified(
  value: unknown,
): ConversationIntentSummary | undefined {
  if (!record(value)) return undefined;
  if (!nonBlank(value.primary_domain)) return undefined;
  const complexity =
    value.complexity === "direct" ||
    value.complexity === "tool_loop" ||
    value.complexity === "planned_dag"
      ? value.complexity
      : undefined;
  const source =
    value.source === "explicit" ||
    value.source === "rule" ||
    value.source === "llm" ||
    value.source === "fallback"
      ? value.source
      : "rule";
  if (!complexity) return undefined;
  const confidence =
    typeof value.confidence === "number" &&
    Number.isFinite(value.confidence) &&
    value.confidence >= 0 &&
    value.confidence <= 1
      ? value.confidence
      : 0.7;
  return {
    primary_domain: value.primary_domain,
    secondary_domains: readStringList(value.secondary_domains),
    complexity,
    confidence,
    source,
    recommended_skills: readStringList(value.recommended_skills),
  };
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
  lastCanvasScene?: ConversationCanvasSceneSync;
  memoryUpdates?: ConversationMemoryUpdate[];
  intent?: ConversationIntentSummary;
  taskPlan?: ConversationTaskPlan;
}
export function evidenceHidden(snapshot: API.RunSnapshot) {
  return (
    snapshot.history_incomplete === true &&
    snapshot.state.failure?.code === "project_evidence_changed"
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
    current.snapshot.state.execution_revision >
      incoming.state.execution_revision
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
  const keepStreaming =
    !terminalStatuses.has(state.status) &&
    !page.items.some(
      (item) => item.kind === "assistant" || item.kind === "reasoning",
    )
      ? current?.streaming
      : undefined;
  return {
    snapshot: { ...incoming, state },
    messages: mergeMessages(current?.messages ?? [], page.items),
    ...(older ? { older } : {}),
    ...(keepStreaming ? { streaming: keepStreaming } : {}),
    ...(lastCanvasScene ? { lastCanvasScene } : {}),
    ...(current?.memoryUpdates?.length
      ? { memoryUpdates: current.memoryUpdates }
      : {}),
    ...(current?.intent ? { intent: current.intent } : {}),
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
