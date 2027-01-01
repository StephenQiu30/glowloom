"use client";

import { citationPin, type ProjectSource } from "./project-citation";
import {
  pinShot,
  quotedShotLabel,
  readQuotedShot,
  type ShotSelection,
} from "./shot-quote";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  createAgentSession,
  createAgentRun,
  getAgentSession,
  getAgentRun,
  listAgentRuns,
  getAgentSubmission,
  getCurrentAgentSubmission,
  getAgentControlStatus,
  commandAgentRun,
  listAgentSkills,
  listAgentMessages,
  getAgentMessage,
} from "@/api/agent";
import { isTransientReadError } from "@/lib/read-error";
import { readProjectModelCatalog } from "@/lib/project-model-catalog";
import {
  captureRequestContext,
  RequestError,
  type ServerEvent,
} from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import { canonical } from "@/components/generation/draft-save";
import {
  emptyPromptDraft,
  validatePromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import {
  useConversationContext,
  type ConversationSettings,
  type OutgoingMessage,
} from "./conversation-context";
import { latestAttempt } from "./conversation-live";
import {
  compareCursor,
  applyPlanStepUpdate,
  applyStreamingEvent,
  isVersionedSkill,
  isSameSkillVersion,
  automaticPlanningModel,
  planningModelAvailable,
  canSubmitConversation,
  draftText,
  evidenceHidden,
  mergeMessages,
  mergeRun,
  readCanvasSceneApplied,
  readMemoryUpdate,
  readMessageParts,
  readTaskPlan,
  skillManifest,
  terminalStatuses,
  isApprovalOutcomeUnknown,
  canRegenerateConversationRun,
  type SourceSegment,
  segmentMatchesDraft,
  type ConversationCanvasSceneSync,
  type ConversationRun,
} from "./conversation-state";
import { useConversationEvents } from "./use-conversation-events";
import {
  confirmsControlCommand,
  controlDeliverySettled,
  controlRevision,
  mergeConversationControl,
  sameControlIntent,
  type ControlCommand,
} from "./conversation-control";
import { useCreationFlow } from "./use-creation-flow";
import { isShotField, type ShotField } from "./shot-fields";
import { useCanvasDraftReferences } from "./use-canvas-draft-references";
import { prepareCanvasMentions } from "./canvas-mentions";
import type { CanvasMentionContext } from "@/components/generation/reference-source";

export type ScriptExcerpt = {
  episode_id?: string;
  continuity?: string;
  version_span?: boolean;
  version_id: string;
  lineage_id: string;
  source_id: string;
  start: number;
  end: number;
};

export type CanvasSelection = {
  canvas_id: string;
  revision: string;
  commit_seq: string;
  node_ids: string[];
};
export interface RequiredSkillMatcher {
  entry?: string;
  scope?: string;
  delivery_kind?: string;
  delivery_count?: number;
  delivery_kind_includes?: string;
}
export function matchesRequiredSkill(
  skill: API.SkillVersion,
  requirement: string | RequiredSkillMatcher,
): boolean {
  if (!skill.enabled) return false;
  if (typeof requirement === "string") {
    return skill.builtin_name === requirement;
  }
  if (
    requirement.entry &&
    skill.entries?.length &&
    !skill.entries.includes(requirement.entry)
  ) {
    return false;
  }
  if (
    requirement.delivery_count !== undefined &&
    skill.delivery_count !== requirement.delivery_count
  )
    return false;
  if (requirement.scope && skill.scope !== requirement.scope) {
    return false;
  }
  if (
    requirement.delivery_kind &&
    skill.delivery_kind !== requirement.delivery_kind
  ) {
    return false;
  }
  if (
    requirement.delivery_kind_includes &&
    !skill.delivery_kinds?.includes(requirement.delivery_kind_includes)
  ) {
    return false;
  }
  return Boolean(skill.builtin_name);
}
export interface ConversationOptions {
  ownerKey: string;
  projectID: string;
  canvasID?: string;
  createCanvas?: boolean;
  requiredPackage?: string | RequiredSkillMatcher;
  generationKind?: "image" | "video";
  studioContext?: { episode_id?: string; source_segment?: SourceSegment };
  creativeBriefID?: string;
  characterSheet?: API.TurnaroundTarget | API.TurnaroundTarget[];
  scriptEpisode?: { episode_id: string; continuity: string };
  scriptExcerpt?: ScriptExcerpt;
  canvasSelection?: CanvasSelection;
  canvasContextIDs?: readonly string[];
  canvasMentions?: CanvasMentionContext;
  shotField?: ShotField;
  cardCount?: number;
  sessionID?: string;
  /** A new conversation promoted in place. Keep its existing stream owner. */
  retainedSessionID?: string;
  enabled: boolean;
  writable?: boolean;
  independent?: boolean;
  includeOperations?: boolean;
  historyRevision?: number;
  initialDraft?: PromptDraft;
  goalContract?: API.GoalContract;
  onDraftChange?: (draft: PromptDraft) => void;
  onAccepted?: (sessionID: string, canvasID?: string) => void;
  /** The destination will read the admitted run and open the event stream. */
  opensSession?: boolean;
  onCanvasSceneApplied?: (scene: ConversationCanvasSceneSync) => void;
}
export type ConversationController = ReturnType<typeof useConversation>;
type Summary = API.RunPage["items"][number];
type Phase = "idle" | "submitting" | "unknown";
type ControlRoute = API.getAgentControlStatusParams;
type ControlFeedback = {
  text: string;
  decisionID?: string;
  requestAction?: API.DecisionInput["action"];
};
type ControlRequest = {
  body: ControlCommand;
  awaitingReceipt: boolean;
  decision?: API.Decision;
};
interface View {
  identity: string;
  outgoing?: OutgoingMessage;
  session: API.SessionView | null;
  sessionID: string | null;
  failedHistory: string[];
  summaries: Summary[];
  timeline: API.ConversationEntry[];
  runs: Record<string, ConversationRun>;
  models: API.ModelResponse[];
  modelCatalogLoading: boolean;
  modelCatalogError: string;
  skills: API.SkillVersion[];
  skillsLoadedAt?: number;
  skillsLoading: boolean;
  skillCatalogError: boolean;
  activeRunID: string | null;
  control: API.ControlStatus | null;
  controlFeedback: ControlFeedback | null;
  historyStatus: "loading" | "ready" | "unavailable";
  checkingSubmission: boolean;
  error: string;
  phase: Phase;
  canRetrySubmission: boolean;
  connection: "connected" | "recovering" | "offline";
  unresolved: string[];
  checkedCompletion?: string;
  olderRuns?: string;
  denied: boolean;
}
interface PendingInput {
  identity: string;
  outgoing?: OutgoingMessage;
  sessionKey: string;
  requestKey: string;
  sessionID?: string;
  draft: PromptDraft;
  quote?: API.QuoteRef;
  body: API.StartRequest;
  title: string;
  sent: boolean;
}

const defaultSettings = (): ConversationSettings => ({
  skills: [],
});
function initialView(identity: string, sessionID?: string): View {
  return {
    identity,
    sessionID: sessionID ?? null,
    session: null,
    failedHistory: [],
    summaries: [],
    timeline: [],
    runs: {},
    models: [],
    modelCatalogLoading: true,
    modelCatalogError: "",
    skills: [],
    skillsLoading: true,
    skillCatalogError: false,
    activeRunID: null,
    control: null,
    controlFeedback: null,
    historyStatus: sessionID ? "loading" : "ready",
    checkingSubmission: false,
    error: "",
    phase: "idle",
    canRetrySubmission: false,
    connection: "connected",
    unresolved: [],
    denied: false,
  };
}
// A catalog can be warming up (503). For initial session GETs retry
// only a lost response. HTTP decisions, submissions and commands never enter
// the history retry path.
async function readConversationPart<T>(
  part: "history" | "catalog" | "accepted",
  read: () => Promise<T>,
  current: () => boolean,
) {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof RequestError) || !current()) throw error;
    const retry =
      (part === "catalog" && error.status === 503) ||
      (part === "accepted" && isTransientReadError(error)) ||
      (error.status === 0 && error.code === "request_unconfirmed");
    if (!retry) throw error;
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!current()) throw error;
    return read();
  }
}

const shotChanged = "原分镜已变化或无法核对，请重新读取并重新选择这一镜。";
const shotUnavailable = "无法核对原分镜或素材，请移除后重新选择。草稿已保留。";

function clearShotError(old: View) {
  return old.error === shotChanged || old.error === shotUnavailable
    ? { ...old, error: "" }
    : old;
}
function message(error: unknown) {
  if (error instanceof RequestError) {
    if (error.code === "conversation_reference_unavailable")
      return "参考暂不可用，请检查上传、访问权限和模型支持的格式。";
    if (error.code === "agent_authorization_blocked")
      return "原任务尚有结果待核对，请先查看原任务。";
    if (error.code === "agent_budget_exceeded")
      return "当前方案超出可执行额度，请调整任务规模后再试。";
    if (error.code === "agent_private_canvas_target_required")
      return "请在当前空间打开可编辑的画布后重试。草稿已保留。";
    if (error.code.includes("conflict"))
      return "会话已发生变化，请刷新后核对原记录。";
  }
  return readErrorMessage(error);
}
function denied(error: unknown) {
  return (
    error instanceof RequestError &&
    (error.status === 403 || error.status === 404)
  );
}
function definiteRejection(error: unknown) {
  return (
    error instanceof RequestError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}
function requireRun(value: API.RunSnapshot, sid: string) {
  if (
    !value ||
    value.session_id !== sid ||
    !value.root_run_id ||
    !Number.isSafeInteger(value.state?.execution_revision) ||
    !value.messages_page ||
    !Array.isArray(value.messages_page.items) ||
    !/^\d+:\d+$/.test(value.snapshot_cursor)
  )
    throw new Error("conversation_contract_unavailable");
  return value;
}

export function useConversation({
  ownerKey,
  projectID,
  canvasID,
  createCanvas = false,
  requiredPackage: requestedPackage,
  generationKind,
  studioContext,
  characterSheet,
  creativeBriefID,
  scriptEpisode,
  scriptExcerpt,
  cardCount,
  canvasSelection: requestedSelection,
  canvasContextIDs,
  canvasMentions,
  shotField: requestedField,
  sessionID,
  retainedSessionID,
  enabled,
  writable = true,
  independent,
  includeOperations = false,
  historyRevision,
  initialDraft,
  goalContract,
  onDraftChange,
  onAccepted,
  opensSession = false,
  onCanvasSceneApplied,
}: ConversationOptions) {
  const showCanvasScene = useEffectEvent((scene: ConversationCanvasSceneSync) =>
    onCanvasSceneApplied?.(scene),
  );
  const sceneCursor = useRef<{ scope: string; scene?: string } | null>(null);
  const memory = useConversationContext();
  const navigateOnAdmission = opensSession && !!onAccepted && !sessionID;
  const consumeSceneHandoff = memory?.consumeSceneHandoff;
  // Other studios can also target a canvas. Only the canvas assistant owns
  // a live selection, including an empty array when nothing is selected.
  const canvasAssistant = !!canvasID && canvasContextIDs !== undefined;
  const canvasPlanning = createCanvas || canvasAssistant;
  const draftPrefix = `${independent ? "" : projectID}/${creativeBriefID ? `brief/${creativeBriefID}/` : ""}`;
  const draftKey =
    draftPrefix +
    (sessionID ??
      (canvasID
        ? `canvas/${canvasID}/new`
        : createCanvas
          ? "canvas/new"
          : "new"));
  const methodKey = (draft: string) => `skills/${projectID}/${draft}`;
  const identity = `${ownerKey}/${projectID}/${draftKey}`;
  const [selection, setSelection] = useState<{
    identity: string;
    source: ProjectSource;
  } | null>(null);
  const evidenceSource =
    selection?.identity === identity ? selection.source : null;
  const [view, setView] = useState(() => {
    const initial = initialView(identity, sessionID);
    const turn =
      enabled && sessionID && memory?.readTurn?.(projectID, sessionID);
    if (turn) {
      initial.activeRunID = turn.runID;
      initial.outgoing = turn.message;
    }
    return initial;
  });
  useEffect(() => {
    if (!enabled || !sessionID) return;
    const turn = memory?.readTurn?.(projectID, sessionID);
    if (turn) memory?.forgetTurn(turn);
  }, [enabled, projectID, sessionID, memory]);
  const state =
    view.identity === identity ? view : initialView(identity, sessionID);
  // Only migrate the draft after the server and the current URL agree.
  // Changing the controller identity here would discard the live reply.
  const savedDraftKey =
    retainedSessionID && retainedSessionID === state.sessionID
      ? draftPrefix + retainedSessionID
      : draftKey;
  const currentRunForRecovery = useEffectEvent(() => state.activeRunID);
  const [localDraft, setLocalDraft] = useState(() => ({
    identity,
    draft: initialDraft ?? memory?.readDraft(draftKey) ?? emptyPromptDraft(),
  }));
  const controlled = !!onDraftChange && !!initialDraft;
  const draft = controlled
    ? initialDraft!
    : localDraft.identity === identity
      ? localDraft.draft
      : emptyPromptDraft();
  const latestDraft = useRef(draft);
  useEffect(() => {
    latestDraft.current = draft;
  }, [draft]);
  // Media preferences are project-wide. Canvas planning mode travels with
  // the draft and admitted session, just like the exact skill version.
  const readSettings = (): ConversationSettings => {
    const project = memory?.readSettings(projectID);
    const local = memory?.readSettings(methodKey(draftKey));
    return {
      ...project,
      modelKey: canvasPlanning ? local?.modelKey : project?.modelKey,
      skills: local?.skills ?? [],
    };
  };
  const [settingsRecord, setSettingsRecord] = useState(() => ({
    identity,
    settings: readSettings(),
  }));
  const storedSettings =
    settingsRecord.identity === identity
      ? settingsRecord.settings
      : readSettings();
  const activeCanvasMentions =
    canvasMentions?.canvasID ===
    (state.session ? state.session.canvas_id : canvasID)
      ? canvasMentions
      : undefined;
  const canvasDraft = useCanvasDraftReferences(
    identity,
    canvasContextIDs,
    activeCanvasMentions,
    state.runs,
  );
  const shotProduction =
    canvasDraft?.task === "produce" ? canvasDraft.selection : undefined;
  const canvasSelection =
    requestedSelection ?? (shotProduction ? undefined : canvasDraft?.selection);
  const shotField =
    requestedField ??
    (isShotField(canvasDraft?.task) ? canvasDraft.task : undefined);
  const requiredPackage =
    requestedPackage ??
    (canvasDraft?.task && !shotProduction
      ? {
          entry: "canvas",
          scope: "canvas-selection",
          delivery_kind: shotField ? "shot-field" : "text",
        }
      : undefined);
  const selectedNodes = canvasSelection?.node_ids.length ?? 0;
  const skillEntry = selectedNodes
    ? "canvas"
    : studioContext
      ? "short-drama"
      : canvasID || createCanvas
        ? "canvas"
        : "chat";
  const availableSkills = state.skills.filter((skill) => {
    if (
      skill.required_input === "single_image_flow" ||
      (skill.required_input === "source_segment" &&
        !studioContext?.source_segment) ||
      (skill.required_input === "creative_brief" && !creativeBriefID) ||
      (skill.required_input === "script_excerpt" && !scriptExcerpt) ||
      (skill.delivery_shape === "shot-list" && cardCount === undefined)
    )
      return false;
    if (skill.publication === "withdrawn" || skill.publication === "superseded")
      return false;
    if (skill.entries?.length && !skill.entries.includes(skillEntry))
      return false;
    if (selectedNodes) {
      return (
        skill.scope === "canvas-selection" &&
        (shotField
          ? selectedNodes <= 20 && skill.delivery_kind === "shot-field"
          : skill.delivery_kind !== "shot-field")
      );
    }
    if (skill.scope === "canvas-selection") return false;
    if (independent && skill.scope === "current-project") {
      // The first send creates and binds a private canvas before the run starts.
      // Other project methods still need an existing project context.
      if (
        !createCanvas ||
        skill.delivery_kind !== "canvas-scene" ||
        !skill.entries?.includes("canvas") ||
        !skill.enabled ||
        !isVersionedSkill(skill)
      )
        return false;
    }
    return (
      !generationKind ||
      (skill.enabled && skill.generation_kind === generationKind)
    );
  });
  const requiredPin = requiredPackage
    ? availableSkills
        .filter(isVersionedSkill)
        .find((skill) => matchesRequiredSkill(skill, requiredPackage))
    : undefined;
  // Do not silently drop a stale pin and run the request with different instructions.
  // A known pin from another entry remains in project memory but is inactive here.
  const selectedSkills = storedSettings.skills.filter((pin) => {
    const item = state.skills.find(
      (s) => isVersionedSkill(s) && isSameSkillVersion(pin, s),
    );
    return (
      !item ||
      !item.enabled ||
      item.publication === "withdrawn" ||
      item.publication === "superseded" ||
      availableSkills.includes(item)
    );
  });
  const settings = {
    ...storedSettings,
    skills: requiredPackage
      ? requiredPin
        ? [requiredPin]
        : []
      : selectedSkills,
  };
  const creationFlow = useCreationFlow(
    identity,
    activeCanvasMentions,
    state.skills,
    Boolean(
      requestedSelection ||
      canvasDraft?.task ||
      requiredPackage ||
      settings.skills.length ||
      generationKind ||
      scriptExcerpt ||
      scriptEpisode ||
      creativeBriefID ||
      studioContext ||
      evidenceSource ||
      shotField ||
      goalContract?.source,
    ),
  );
  const needsSkill =
    !!creationFlow.flow ||
    !!requiredPackage ||
    !!generationKind ||
    !!selectedNodes ||
    settings.skills.length > 0;
  const staleSkill = settings.skills.some(
    (pin) =>
      !availableSkills.some(
        (skill) =>
          skill.enabled &&
          isVersionedSkill(skill) &&
          isSameSkillVersion(pin, skill),
      ),
  );
  const quoteRequest = useRef(0);
  const [readingQuote, setReadingQuote] = useState<string | null>(null);
  const quotePending = readingQuote === identity;
  const [quote, setQuote] = useState<{
    identity: string;
    ref: API.QuoteRef;
    text: string;
    round?: string;
  } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [skillRefreshKey, setSkillRefreshKey] = useState(0);
  const [modelRefreshKey, setModelRefreshKey] = useState(0);
  const signal = useRef<AbortSignal | null>(null),
    activeIdentity = useRef(identity),
    sid = useRef<string | null>(sessionID ?? null);
  const pending = useRef<PendingInput | null>(null),
    flight = useRef(false);
  const runRequests = useRef(new Map<string, Promise<API.RunSnapshot>>());
  const controlRequests = useRef(new Map<string, ControlRequest>());
  const latestSummary = state.summaries.at(-1);
  const lastManifest = latestSummary
    ? state.runs[latestSummary.root_run_id]?.snapshot.manifest
    : undefined;
  const lastModelKey: unknown = lastManifest?.model_key;
  const autoMode =
    canvasPlanning &&
    (settings.modelKey === null ||
      (settings.modelKey === undefined &&
        (lastManifest?.planning_mode === "auto" || !lastModelKey)));
  const selectedKey =
    settings.modelKey ??
    (typeof lastModelKey === "string" && lastModelKey.trim()
      ? lastModelKey
      : undefined);
  // Keep the chosen release and session history. For a new studio chat,
  // prefer a compatible planner that can actually carry out tool calls.
  const automatic =
    autoMode || (studioContext && !selectedKey)
      ? automaticPlanningModel(state.models, draft, !!studioContext)
      : undefined;
  const model = automatic
    ? automatic.model
    : selectedKey
      ? state.models.find((item) => item.key === selectedKey)
      : state.models[0];
  const activeRun = state.activeRunID
    ? state.runs[state.activeRunID]
    : undefined;
  // A quick MCP commit can precede the browser's SSE subscription. Observe
  // the merged snapshot and live events once, outside React state updaters.
  // An existing session's first load establishes the history baseline.
  useEffect(() => {
    if (
      !enabled ||
      !activeRun ||
      state.denied ||
      evidenceHidden(activeRun.snapshot)
    )
      return;
    const scope = [
      ownerKey,
      projectID,
      activeRun.snapshot.session_id,
      activeRun.snapshot.root_run_id,
    ].join("/");
    const scene = activeRun.lastCanvasScene;
    const key =
      scene &&
      JSON.stringify([scene.canvasId, scene.focusNodeId, scene.createdNodeIds]);
    const last = sceneCursor.current;
    if (last?.scope !== scope) {
      sceneCursor.current = { scope, scene: key };
      // A fast result can beat routing from the home composer. Follow that
      // one admission once without jumping to old work on a later reload.
      if (
        canvasID &&
        consumeSceneHandoff?.(scope, canvasID) &&
        scene?.canvasId === canvasID
      )
        showCanvasScene(scene);
      return;
    }
    if (!scene || last.scene === key) return;
    sceneCursor.current = { scope, scene: key };
    showCanvasScene(scene);
  }, [
    enabled,
    activeRun,
    state.denied,
    ownerKey,
    projectID,
    canvasID,
    consumeSceneHandoff,
  ]);
  const stopping =
    state.control?.current_decision?.root_run_id === state.activeRunID &&
    state.control.current_decision.action === "stop" &&
    state.control.delivery_status === "pending";
  const active =
    (!!state.activeRunID &&
      (!activeRun || !terminalStatuses.has(activeRun.snapshot.state.status))) ||
    stopping;
  const authorized = enabled && writable && !!projectID && !state.denied;
  const historyUnavailable =
    enabled &&
    !!state.sessionID &&
    state.historyStatus === "unavailable" &&
    !state.denied &&
    state.phase === "idle";
  const submissionBusy =
    quotePending ||
    state.historyStatus !== "ready" ||
    state.modelCatalogLoading ||
    !!state.modelCatalogError ||
    (needsSkill && state.skillsLoading) ||
    state.checkingSubmission ||
    state.phase !== "idle" ||
    state.unresolved.length > 0 ||
    (!!state.sessionID && !state.session);
  const needsProduct = requiredPackage === "product-script" && !creativeBriefID;
  const canStartSubmission =
    authorized && !needsProduct && !submissionBusy && !active;

  const mentioned = prepareCanvasMentions(
    draft,
    activeCanvasMentions,
    canvasDraft?.task ? [] : canvasDraft?.nodes,
  );
  const segment = studioContext?.source_segment;
  const productionError =
    segment &&
    (!segmentMatchesDraft(segment, draft) ||
      quote?.identity === identity ||
      requestedSelection ||
      evidenceSource ||
      mentioned.pin ||
      creationFlow.flow ||
      shotField ||
      shotProduction ||
      characterSheet ||
      scriptExcerpt ||
      scriptEpisode ||
      creativeBriefID ||
      goalContract?.source)
      ? "请只保留原片段对应的视频版本，或重新选择片段。"
      : characterSheet &&
          (canvasSelection ||
            shotProduction ||
            settings.skills.length ||
            requiredPackage ||
            scriptExcerpt ||
            scriptEpisode ||
            evidenceSource ||
            mentioned.pin ||
            shotField ||
            creativeBriefID ||
            goalContract?.source ||
            draft.references.length ||
            creationFlow.flow ||
            quote?.identity === identity)
        ? "请单独制作角色三视图，移除其他任务和引用。"
        : shotProduction &&
            (requestedSelection ||
              requiredPackage ||
              settings.skills.length ||
              scriptExcerpt ||
              scriptEpisode ||
              evidenceSource ||
              mentioned.pin ||
              shotField ||
              goalContract?.source)
          ? "制作所选分镜时，请先移除其他任务、技能和节点引用。"
          : undefined;
  const mentionError =
    canvasDraft?.error ??
    mentioned.error ??
    productionError ??
    creationFlow.error;
  function checkSubmission() {
    if (needsProduct)
      return { allowed: false, reason: "请先选择或登记商品版本。" };
    if (historyUnavailable)
      return { allowed: false, reason: "请先重新读取对话" };
    if (
      cardCount !== undefined &&
      (!scriptExcerpt ||
        !Number.isInteger(cardCount) ||
        cardCount < 1 ||
        cardCount > 100)
    )
      return { allowed: false, reason: "分镜数须为 1 到 100 的整数" };
    if (mentionError) return { allowed: false, reason: mentionError };
    const input = draftText(draft).trim();
    if (input === "@")
      return { allowed: false, reason: "请选择要引用的节点或素材" };
    if (input === "/")
      return { allowed: false, reason: "请选择技能或输入创作要求" };
    if (needsSkill && state.skillCatalogError)
      return {
        allowed: false,
        reason: "无法读取技能目录，请重试或移除已选技能。",
      };
    if (!state.skillsLoading && staleSkill)
      return {
        allowed: false,
        reason: "所选技能版本已不可用，请移除或重新选择。",
      };
    if (requiredPackage && !requiredPin)
      return {
        allowed: false,
        reason: state.skillsLoading
          ? "正在读取制作能力"
          : "此项目无法使用所选制作能力，请重新读取。",
      };
    if (!settings.skills.length && (selectedNodes || generationKind))
      return {
        allowed: false,
        reason: selectedNodes
          ? "请选择适用于当前画布选区的技能。"
          : "请选择适用于当前创作类型的技能。",
      };
    return canSubmitConversation({
      draft:
        !canvasAssistant ||
        creationFlow.flow ||
        requiredPackage ||
        canvasSelection
          ? draft
          : mentioned.input,
      planningModel: model,
      models: state.models,
      authorized,
      busy: submissionBusy,
      active,
    });
  }
  const allowed = checkSubmission();
  const current = () =>
    activeIdentity.current === identity && !signal.current?.aborted;
  const patch = useCallback(
    (change: (old: View) => View) =>
      setView((old) => (old.identity === identity ? change(old) : old)),
    [identity],
  );
  const clearQuote = useCallback(() => {
    quoteRequest.current++;
    setReadingQuote(null);
    setQuote(null);
    patch(clearShotError);
  }, [patch]);
  // Refresh the shared title once after a live turn, including a fast reply
  // that was already complete when the first run snapshot arrived.
  const titleRun = useRef<string | null>(null);
  const titleRunID = activeRun?.snapshot.root_run_id;
  const titleSettled =
    !!activeRun && terminalStatuses.has(activeRun.snapshot.state.status);
  const announceTitle = useEffectEvent(() => memory?.changed());
  useEffect(() => {
    const sessionID = state.sessionID;
    if (!enabled || state.denied || !sessionID || !titleRunID || !projectID)
      return;
    if (!titleSettled) {
      titleRun.current = titleRunID;
      return;
    }
    if (titleRun.current !== titleRunID && state.session?.title !== "新会话")
      return;
    const controller = new AbortController();
    const { isCurrent } = captureRequestContext();
    void getAgentSession(
      { pid: projectID, sid: sessionID },
      { signal: controller.signal },
    )
      .then((session) => {
        if (
          controller.signal.aborted ||
          !isCurrent() ||
          session.id !== sessionID ||
          session.project_id !== projectID
        )
          return;
        titleRun.current = null;
        announceTitle();
        patch((old) =>
          old.session?.id === sessionID && old.session.title !== session.title
            ? { ...old, session: { ...old.session, title: session.title } }
            : old,
        );
      })
      .catch(() => {
        /* A title refresh must not interrupt the conversation. */
      });
    return () => controller.abort();
  }, [
    enabled,
    state.denied,
    state.sessionID,
    state.session?.title,
    titleRunID,
    titleSettled,
    projectID,
    patch,
  ]);

  const settledSubmission =
    activeRun &&
    terminalStatuses.has(activeRun.snapshot.state.status) &&
    state.unresolved.includes(activeRun.snapshot.root_run_id)
      ? activeRun.snapshot.root_run_id
      : null;
  // A terminal event can beat the business receipt. Keep the send lock,
  // but don't ask the creator to resolve a normal in-flight status read.
  const verifyingCompletion =
    !!settledSubmission &&
    state.checkedCompletion !== settledSubmission &&
    activeRun?.snapshot.state.status === "completed" &&
    state.historyStatus === "ready" &&
    !state.denied;
  useEffect(() => {
    if (
      !enabled ||
      !projectID ||
      !state.sessionID ||
      !settledSubmission ||
      state.historyStatus !== "ready" ||
      state.denied
    )
      return;
    const controller = new AbortController();
    const { isCurrent } = captureRequestContext();
    const checked = (unresolved?: string[]) => {
      if (controller.signal.aborted || !isCurrent()) return;
      patch((old) =>
        old.activeRunID === settledSubmission && !old.denied
          ? {
              ...old,
              checkedCompletion: settledSubmission,
              unresolved: unresolved ?? old.unresolved,
            }
          : old,
      );
    };
    void getCurrentAgentSubmission(
      { pid: projectID, sid: state.sessionID },
      { signal: controller.signal },
    ).then(
      (submission) => checked(submission.unresolved_run_ids ?? []),
      () => checked(),
    );
    return () => controller.abort();
  }, [
    enabled,
    projectID,
    state.sessionID,
    state.denied,
    state.historyStatus,
    settledSubmission,
    patch,
  ]);
  const publishControl = useCallback(
    (route: ControlRoute, status: API.ControlStatus) => {
      patch((old) => {
        const decision = status.current_decision;
        if (
          old.denied ||
          old.sessionID !== route.sid ||
          old.activeRunID !== route.rid ||
          (decision?.root_run_id && decision.root_run_id !== route.rid) ||
          (decision?.session_id && decision.session_id !== route.sid)
        )
          return old;
        const control = mergeConversationControl(old.control, status);
        if (control === old.control) return old;
        const feedback = old.controlFeedback;
        return {
          ...old,
          control,
          controlFeedback:
            feedback?.decisionID &&
            control.current_decision?.decision_id &&
            (feedback.decisionID !== control.current_decision.decision_id ||
              controlDeliverySettled(control.delivery_status))
              ? null
              : feedback,
        };
      });
    },
    [patch],
  );
  const readControl = useCallback(
    async (route: ControlRoute, requestSignal?: AbortSignal) => {
      const { isCurrent: inContext } = captureRequestContext();
      const status = await getAgentControlStatus(route, {
        signal: requestSignal,
      });
      if (requestSignal?.aborted || !inContext())
        throw new RequestError("identity_or_scope_changed");
      if (
        (status.current_decision?.root_run_id &&
          status.current_decision.root_run_id !== route.rid) ||
        (status.current_decision?.session_id &&
          status.current_decision.session_id !== route.sid)
      )
        throw new RequestError("invalid_receipt");
      publishControl(route, status);
      return status;
    },
    [publishControl],
  );
  function changeDraft(value: PromptDraft) {
    const text = draftText(value).trim();
    canvasDraft?.updatePins(!!text && text !== "@");
    latestDraft.current = value;
    if (controlled) onDraftChange!(value);
    else setLocalDraft({ identity, draft: value });
    memory?.saveDraft(savedDraftKey, value);
  }
  function changeSettings(value: ConversationSettings) {
    if (canvasDraft?.task && settings.skills.length && !value.skills.length)
      canvasDraft.choose(undefined);
    const next =
      requiredPackage || value.skills === settings.skills
        ? { ...value, skills: storedSettings.skills }
        : value;
    setSettingsRecord({ identity, settings: next });
    memory?.saveSettings(projectID, {
      ...next,
      modelKey: canvasPlanning
        ? memory.readSettings(projectID)?.modelKey
        : next.modelKey,
      skills: [],
    });
    memory?.saveSettings(
      methodKey(state.sessionID ? draftPrefix + state.sessionID : draftKey),
      {
        skills: next.skills,
        ...(canvasPlanning ? { modelKey: next.modelKey } : {}),
      },
    );
  }
  const applyRun = useCallback(
    (value: API.RunSnapshot, resetHistory = false, outsidePage = false) => {
      const run = requireRun(value, sid.current ?? "");
      patch((old) => {
        if (old.denied) return old;
        const found = old.summaries.find(
          (item) => item.root_run_id === run.root_run_id,
        );
        const merged = mergeRun(old.runs[run.root_run_id], run, resetHistory);
        const summary: Summary = {
          root_run_id: run.root_run_id,
          session_id: run.session_id,
          accepted_revision:
            found?.accepted_revision ?? run.state.execution_revision,
          created_at: found?.created_at ?? new Date().toISOString(),
          status: merged.snapshot.state.status,
          input_excerpt: merged.snapshot.input?.plain_text ?? "",
          ...(run.retry_of_run_id
            ? { retry_of_run_id: run.retry_of_run_id }
            : {}),
        };
        return {
          ...old,
          outgoing:
            old.phase !== "submitting" && old.activeRunID === run.root_run_id
              ? undefined
              : old.outgoing,
          runs: {
            ...old.runs,
            [run.root_run_id]: merged,
          },
          summaries: outsidePage
            ? old.summaries
            : [
                ...old.summaries.filter(
                  (item) => item.root_run_id !== run.root_run_id,
                ),
                summary,
              ].sort((a, b) => a.accepted_revision - b.accepted_revision),
        };
      });
    },
    [patch],
  );
  const restoreTurn = useEffectEvent(async (id: string) => {
    const scope = signal.current;
    try {
      await loadRun(id);
    } catch {
      if (scope === signal.current && !scope?.aborted)
        patch((old) =>
          old.failedHistory.includes(id)
            ? old
            : { ...old, failedHistory: [...old.failedHistory, id] },
        );
    }
  });
  const missingTurns =
    enabled && !state.denied && state.historyStatus === "ready"
      ? state.summaries
          .map((item) => item.root_run_id)
          .reverse()
          .filter((id) => !state.runs[id] && !state.failedHistory.includes(id))
          .slice(0, 3)
          .join(",")
      : "";
  useEffect(() => {
    if (missingTurns)
      for (const id of missingTurns.split(",")) void restoreTurn(id);
  }, [missingTurns, identity, refreshKey]);
  async function loadRun(runID: string) {
    const session = sid.current;
    if (!session) throw new Error("session_required");
    const scope = signal.current;
    const key = `${identity}/${runID}`;
    const existing = runRequests.current.get(key);
    if (existing) return existing;
    const operation = getAgentRun(
      { pid: projectID, sid: session, rid: runID },
      { signal: signal.current ?? undefined },
    )
      .then((value) => {
        if (current() && scope === signal.current && sid.current === session)
          applyRun(value);
        return value;
      })
      .finally(() => runRequests.current.delete(key));
    runRequests.current.set(key, operation);
    return operation;
  }
  useEffect(() => {
    const controller = new AbortController();
    const sameScope = activeIdentity.current === identity;
    const lookupSession = sessionID ?? (sameScope ? sid.current : null);
    signal.current = controller.signal;
    activeIdentity.current = identity;
    sid.current = lookupSession;
    if (!sameScope) {
      pending.current = null;
      controlRequests.current.clear();
      flight.current = false;
    }
    setView((old) =>
      old.identity === identity
        ? {
            ...old,
            historyStatus: lookupSession ? "loading" : "ready",
            error: "",
            controlFeedback:
              old.controlFeedback?.decisionID ||
              old.controlFeedback?.requestAction
                ? old.controlFeedback
                : null,
            phase: pending.current ? "unknown" : old.phase,
          }
        : initialView(identity, sessionID),
    );
    if (!enabled || !projectID) {
      setView({
        ...initialView(identity, sessionID),
        historyStatus: "unavailable",
        modelCatalogLoading: false,
        skillsLoading: false,
      });
      return () => controller.abort();
    }
    if (!lookupSession) return () => controller.abort();
    const options = { signal: controller.signal };
    const { isCurrent: inContext } = captureRequestContext();
    const isCurrent = () => !controller.signal.aborted && inContext();
    function watchAccess<T>(read: () => Promise<T>): Promise<T> {
      return readConversationPart("history", read, isCurrent).catch(
        (error: unknown) => {
          if (isCurrent() && denied(error)) {
            clearQuote();
            patch((old) => ({
              ...old,
              historyStatus: "unavailable",
              error: message(error),
              denied: true,
              outgoing: undefined,
              failedHistory: [],
              summaries: [],
              timeline: [],
              runs: {},
              session: null,
              control: null,
              controlFeedback: null,
              activeRunID: null,
              olderRuns: undefined,
              unresolved: [],
            }));
            controller.abort();
          }
          throw error;
        },
      );
    }
    const route = { pid: projectID, sid: lookupSession };
    void Promise.all([
      watchAccess(() => getAgentSession(route, options)),
      watchAccess(() =>
        listAgentRuns(
          includeOperations ? { ...route, include_operations: true } : route,
          options,
        ),
      ),
      watchAccess(() => getCurrentAgentSubmission(route, options)),
    ])
      .then(
        async ([session, page, submission]) => {
          if (!isCurrent()) return;
          if (
            session.id !== lookupSession ||
            session.project_id !== projectID ||
            (canvasID && session.canvas_id !== canvasID)
          )
            throw new Error("session_scope_mismatch");
          sid.current = session.id;
          const activeRunID =
            session.run?.root_run_id ??
            submission.active_run?.root_run_id ??
            null;
          patch((old) => ({
            ...old,
            historyStatus: "ready",
            denied: false,
            session,
            sessionID: session.id,
            summaries: page.items,
            timeline: page.timeline ?? [],
            olderRuns: page.next_cursor,
            activeRunID,
            control: activeRunID === old.activeRunID ? old.control : null,
            controlFeedback:
              activeRunID === old.activeRunID ? old.controlFeedback : null,
            unresolved: submission.unresolved_run_ids ?? [],
          }));
          if (session.run) {
            // Direct-only pages may not include the latest (older) terminal run.
            // Keep its revision for admission without moving it past newer media.
            const outsidePage =
              !!page.timeline &&
              terminalStatuses.has(session.run.state.status) &&
              !page.items.some(
                (item) => item.root_run_id === session.run?.root_run_id,
              );
            applyRun(session.run, false, outsidePage);
            try {
              await readControl(
                {
                  pid: projectID,
                  sid: session.id,
                  rid: session.run.root_run_id,
                },
                controller.signal,
              );
            } catch {
              /* Agent read remains usable when the business receipt is still synchronizing. */
            }
          }
        },
        async (error: unknown) => {
          if (!isCurrent()) return;
          patch((old) => ({
            ...old,
            historyStatus: "unavailable",
            error: message(error),
          }));
          // Go decisions remain independently readable when execution is offline.
          const knownRun = currentRunForRecovery();
          if (sameScope && knownRun) {
            try {
              await readControl({ ...route, rid: knownRun }, controller.signal);
            } catch {
              /* Keep the last acknowledged business facts. */
            }
          }
        },
      )
      .catch((error) => {
        if (isCurrent())
          patch((old) => ({
            ...old,
            error: message(error),
            historyStatus: "unavailable",
          }));
      });
    return () => controller.abort();
  }, [
    identity,
    projectID,
    canvasID,
    sessionID,
    enabled,
    includeOperations,
    historyRevision,
    refreshKey,
    clearQuote,
    patch,
    applyRun,
    readControl,
  ]);

  useEffect(() => {
    if (!enabled || !projectID) return;
    const controller = new AbortController();
    const { isCurrent: inContext } = captureRequestContext();
    const isCurrent = () => !controller.signal.aborted && inContext();
    patch((old) => ({ ...old, modelCatalogLoading: true }));
    void readConversationPart(
      "catalog",
      () =>
        readProjectModelCatalog(
          {
            project_id: projectID,
            capability: "text.generate",
            mode: "text_to_text",
            limit: 200,
          },
          { signal: controller.signal },
        ),
      isCurrent,
    )
      .then((models) => {
        if (!isCurrent()) return;
        patch((old) => ({
          ...old,
          models: models.filter(planningModelAvailable),
          modelCatalogLoading: false,
          modelCatalogError: "",
        }));
      })
      .catch((error) => {
        if (isCurrent())
          patch((old) => ({
            ...old,
            models: [],
            modelCatalogLoading: false,
            modelCatalogError: message(error),
          }));
      });
    return () => controller.abort();
  }, [enabled, projectID, refreshKey, modelRefreshKey, patch]);

  useEffect(() => {
    if (!enabled || !projectID) return;
    const controller = new AbortController();
    const { isCurrent: inContext } = captureRequestContext();
    const isCurrent = () => !controller.signal.aborted && inContext();
    patch((old) => ({ ...old, skillsLoading: true, skillCatalogError: false }));
    void readConversationPart(
      "catalog",
      () => listAgentSkills({ pid: projectID }, { signal: controller.signal }),
      isCurrent,
    ).then(
      (skills) => {
        if (isCurrent()) {
          const loaded = Date.now();
          patch((old) => ({
            ...old,
            skills: Array.isArray(skills) ? skills : [],
            skillsLoadedAt: loaded,
            skillsLoading: false,
            skillCatalogError: !Array.isArray(skills),
          }));
        }
      },
      () => {
        if (isCurrent())
          patch((old) => ({
            ...old,
            skills: [],
            skillsLoading: false,
            skillCatalogError: true,
          }));
      },
    );
    return () => controller.abort();
  }, [enabled, projectID, refreshKey, skillRefreshKey, patch]);

  const receiveEvent = useCallback(
    (event: ServerEvent) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      patch((old) => {
        const id = old.activeRunID;
        if (
          !id ||
          !(id in old.runs) ||
          !("root_run_id" in data) ||
          data.root_run_id !== id
        )
          return old;
        const run = old.runs[id]!;
        if (evidenceHidden(run.snapshot)) return old;
        if (
          event.event === "agent.state" &&
          "execution_revision" in data &&
          typeof data.execution_revision === "number" &&
          Number.isSafeInteger(data.execution_revision) &&
          data.execution_revision >= run.snapshot.state.execution_revision &&
          "status" in data &&
          typeof data.status === "string"
        ) {
          // The terminal frame can precede both the final text and the stop
          // receipt. Swap the preview atomically when the snapshot arrives.
          if (run.streaming && terminalStatuses.has(data.status)) return old;
          const nextRun: ConversationRun = {
            ...run,
            snapshot: {
              ...run.snapshot,
              state: data as API.RunSnapshot["state"],
            },
          };
          return {
            ...old,
            runs: {
              ...old.runs,
              [id]: nextRun,
            },
          };
        }
        if (
          event.event.startsWith("run.input.") ||
          event.event === "skill.applied" ||
          event.event === "skill.activated" ||
          event.event === "context.usage" ||
          event.event === "web.sources"
        ) {
          if (
            terminalStatuses.has(run.snapshot.state.status) ||
            !/^\d+:\d+$/.test(event.id) ||
            compareCursor(event.id, run.snapshot.snapshot_cursor) <= 0
          )
            return old;
          const snapshot: API.RunSnapshot = {
            ...run.snapshot,
            snapshot_cursor: event.id,
            events: [
              ...(run.snapshot.events ?? []),
              { event_type: event.event, payload: data },
            ],
          };
          const next = { ...run, snapshot };
          if (event.event === "run.input.opened") delete next.streaming;
          return { ...old, runs: { ...old.runs, [id]: next } };
        }
        if (event.id.startsWith("ephemeral:")) {
          if (terminalStatuses.has(run.snapshot.state.status)) return old;
          const latest = latestAttempt(run.snapshot);
          if (
            latest &&
            "attempt" in data &&
            data.attempt !== latest &&
            !("delegation_id" in data)
          )
            return old;
        }
        if (event.event === "canvas.scene.applied") {
          const applied = readCanvasSceneApplied(
            data as Record<string, unknown>,
          );
          if (!applied) return old;
          return {
            ...old,
            runs: {
              ...old.runs,
              [id]: { ...run, lastCanvasScene: applied },
            },
          };
        }
        if (event.event === "memory.preference.updated") {
          const updated = readMemoryUpdate(data);
          if (!updated) return old;
          const prev = run.memoryUpdates ?? [];
          const next = [
            ...prev.filter(
              (item) =>
                !(
                  item.preference.id === updated.preference.id &&
                  item.action === updated.action
                ),
            ),
            updated,
          ];
          return {
            ...old,
            runs: {
              ...old.runs,
              [id]: { ...run, memoryUpdates: next },
            },
          };
        }
        if (event.event === "plan.created") {
          const taskPlan = readTaskPlan(data);
          if (!taskPlan) return old;
          return {
            ...old,
            runs: {
              ...old.runs,
              [id]: { ...run, taskPlan },
            },
          };
        }
        if (event.event === "plan.step.updated") {
          const taskPlan = applyPlanStepUpdate(run.taskPlan, data);
          if (!taskPlan || taskPlan === run.taskPlan) return old;
          return {
            ...old,
            runs: {
              ...old.runs,
              [id]: { ...run, taskPlan },
            },
          };
        }
        const nextStreaming = applyStreamingEvent(
          run.streaming,
          event.event,
          data as Record<string, unknown>,
        );
        if (nextStreaming) {
          if (nextStreaming === run.streaming) return old;
          return {
            ...old,
            runs: {
              ...old.runs,
              [id]: { ...run, streaming: nextStreaming },
            },
          };
        }
        const parts =
          "message_parts" in data
            ? readMessageParts(data.message_parts, id)
            : [];
        if (!parts.length) return old;
        const nextRun: ConversationRun = {
          ...run,
          messages: mergeMessages(run.messages, parts),
        };
        if (parts.some((part) => part.kind === "assistant")) {
          delete nextRun.streaming;
        }
        return {
          ...old,
          runs: {
            ...old.runs,
            [id]: nextRun,
          },
        };
      });
    },
    [patch],
  );
  const connection = useCallback(
    (value: View["connection"]) =>
      patch((old) => ({ ...old, connection: value })),
    [patch],
  );
  useConversationEvents({
    identity,
    projectID,
    sessionID: state.sessionID,
    run: activeRun?.snapshot,
    pendingRunID:
      enabled &&
      !createCanvas &&
      !navigateOnAdmission &&
      !state.denied &&
      state.connection !== "offline"
        ? state.activeRunID
        : undefined,
    refreshKey,
    onSnapshot: applyRun,
    onEvent: receiveEvent,
    onConnection: connection,
  });

  async function accepted(command: PendingInput, receipt: API.AcceptedRun) {
    if (!current()) return;
    if (!receipt.root_run_id || receipt.session_id !== command.sessionID)
      throw new Error("invalid_admission_receipt");
    const scope = [
      ownerKey,
      projectID,
      receipt.session_id,
      receipt.root_run_id,
    ].join("/");
    if (sceneCursor.current?.scope !== scope) sceneCursor.current = { scope };
    pending.current = null;
    patch((old) => ({
      ...old,
      phase: "idle",
      canRetrySubmission: false,
      sessionID: command.sessionID!,
      activeRunID: receipt.root_run_id,
      error: "",
      control: receipt.root_run_id === old.activeRunID ? old.control : null,
      controlFeedback:
        receipt.root_run_id === old.activeRunID ? old.controlFeedback : null,
    }));
    if (!command.body.retry_of_run_id) {
      creationFlow.clear();
      if (canonical(latestDraft.current) === canonical(command.draft)) {
        canvasDraft?.clear();
        changeDraft(emptyPromptDraft());
      }
      clearQuote();
    }
    const remaining =
      !command.body.retry_of_run_id &&
      canonical(latestDraft.current) === canonical(command.draft)
        ? emptyPromptDraft()
        : latestDraft.current;
    // A newly created canvas opens the project-owned sidebar, even when
    // creation started in the independent home workspace.
    const admittedKey =
      (createCanvas ? `${projectID}/` : draftPrefix) + command.sessionID!;
    memory?.saveDraft(admittedKey, remaining);
    if (savedDraftKey !== admittedKey) {
      const newDraftKey = methodKey(savedDraftKey);
      const pendingChoice = memory?.readSettings(newDraftKey);
      if (pendingChoice) {
        memory?.saveSettings(methodKey(admittedKey), pendingChoice);
        memory?.saveSettings(newDraftKey, defaultSettings());
      }
      if (onAccepted) memory?.saveDraft(savedDraftKey, emptyPromptDraft());
    }
    // The destination loads the new canvas history and run. Requests from
    // the outgoing composer would race its own cleanup during navigation.
    const openingCanvas = createCanvas && onAccepted && command.body.canvas_id;
    if (openingCanvas) memory?.rememberSceneHandoff(scope, openingCanvas);
    else {
      if (navigateOnAdmission && command.outgoing)
        memory?.rememberTurn({
          projectID,
          sessionID: receipt.session_id,
          runID: receipt.root_run_id,
          message: command.outgoing,
        });
      memory?.changed();
    }
    const acceptedEvidence = command.body.manifest?.project_evidence;
    if (acceptedEvidence)
      setSelection((old) =>
        old?.identity === identity &&
        canonical(citationPin(old.source)) === canonical(acceptedEvidence)
          ? null
          : old,
      );
    onAccepted?.(command.sessionID!, command.body.canvas_id);
    if (openingCanvas || navigateOnAdmission) return;
    await readAccepted(receipt.root_run_id);
  }

  async function readAccepted(runID: string) {
    // Preserve the admission and its early event subscription through a lost
    // first snapshot. Retry only the same GET while this scope is current.
    const scope = signal.current;
    const session = sid.current;
    const live = () =>
      current() && scope === signal.current && session === sid.current;
    try {
      await readConversationPart("accepted", () => loadRun(runID), live);
    } catch {
      if (live())
        patch((old) =>
          old.activeRunID === runID && !old.runs[runID] && !old.denied
            ? {
                ...old,
                error: "已受理，暂时无法读取回复。",
                connection: "offline",
              }
            : old,
        );
    }
  }
  // Navigation is asynchronous and can be interrupted. A page that is
  // still mounted takes over the accepted run without replaying the POST.
  const recoverNavigation = useEffectEvent(readAccepted);
  const pendingNavigation =
    navigateOnAdmission &&
    state.phase === "idle" &&
    !state.denied &&
    !activeRun &&
    !state.error &&
    state.activeRunID;
  useEffect(() => {
    if (!pendingNavigation) return;
    const timer = window.setTimeout(
      () => void recoverNavigation(pendingNavigation),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [identity, pendingNavigation]);
  // A timed-out POST can still commit after the first submission lookup.
  // Poll only its receipt. Only an explicit retry may replay the frozen POST.
  const recoverSubmission = useEffectEvent(async (command: PendingInput) => {
    if (
      !current() ||
      pending.current !== command ||
      command.identity !== identity ||
      !command.sent ||
      !command.sessionID ||
      command.sessionID !== sid.current ||
      state.phase !== "unknown" ||
      !authorized
    )
      return false;
    if (flight.current) return true;
    flight.current = true;
    try {
      await submitPending(command, "check");
    } catch {
      // A transient read failure must not discard the draft or trigger a send.
    } finally {
      if (activeIdentity.current === identity) flight.current = false;
    }
    return pending.current === command;
  });
  useEffect(() => {
    const command = pending.current;
    if (
      !authorized ||
      state.phase !== "unknown" ||
      !command?.sent ||
      !command.sessionID
    )
      return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const delays = [1000, 2000, 4000, 8000, 12000, 15000, 20000];
    const schedule = (index: number) => {
      const delay = delays[index];
      if (delay === undefined || stopped) return;
      timer = setTimeout(async () => {
        if (!stopped && (await recoverSubmission(command))) schedule(index + 1);
      }, delay);
    };
    schedule(0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [authorized, identity, state.phase, state.sessionID]);
  async function submitPending(
    command: PendingInput,
    action: "send" | "check",
  ) {
    if (!current() || command.identity !== identity) return;
    // A missing session response cannot be resolved by a read. Only the
    // explicit retry may recreate the session with its original request key.
    if (action === "check" && (!command.sessionID || !command.sent)) {
      patch((old) => ({
        ...old,
        phase: "unknown",
        canRetrySubmission: true,
        error: "会话尚未确认，任务尚未提交。草稿已保留，可重试发送。",
      }));
      return;
    }
    if (!command.sessionID) {
      const session = await createAgentSession(
        { pid: projectID },
        {
          request_id: command.sessionKey,
          title: command.title,
          ...(command.body.canvas_id
            ? { canvas_id: command.body.canvas_id }
            : createCanvas || command.body.goal_contract?.kind === "production"
              ? { create_private_canvas: true }
              : {}),
        },
        { signal: signal.current ?? undefined },
      );
      if (!current()) return;
      if (
        !session.id ||
        session.project_id !== projectID ||
        ((createCanvas || command.body.goal_contract?.kind === "production") &&
          !session.canvas_id) ||
        (command.body.canvas_id && session.canvas_id !== command.body.canvas_id)
      ) {
        patch((old) => ({
          ...old,
          phase: "unknown",
          canRetrySubmission: true,
          error: "尚未确认目标画布。可在本页重试原请求。",
        }));
        return;
      }
      command.sessionID = session.id;
      sid.current = session.id;
      if (session.canvas_id) command.body.canvas_id = session.canvas_id;
      command.body.expected_execution_revision = session.execution_revision;
      patch((old) => ({ ...old, session, sessionID: session.id }));
    }
    if (command.sent) {
      try {
        const receipt = await getAgentSubmission(
          {
            pid: projectID,
            sid: command.sessionID,
            requestId: command.requestKey,
          },
          { signal: signal.current ?? undefined },
        );
        if (pending.current !== command || !current()) return;
        await accepted(command, receipt);
        return;
      } catch (error) {
        if (pending.current !== command || !current()) return;
        if (!(error instanceof RequestError && error.status === 404))
          throw error;
        if (action === "check") {
          patch((old) => ({
            ...old,
            phase: "unknown",
            canRetrySubmission: true,
            error: "尚未查到受理记录，可在本页重试原请求。",
          }));
          return;
        }
      }
    }
    command.sent = true;
    const receipt = await createAgentRun(
      { pid: projectID, sid: command.sessionID },
      command.body,
      { signal: signal.current ?? undefined },
    );
    await accepted(command, receipt);
  }
  async function send() {
    if (needsProduct || flight.current || !writable || !current()) return;
    let command = pending.current;
    if (!command) {
      if (!allowed.allowed || !model) return;
      const frozen = structuredClone(draft),
        requestKey = crypto.randomUUID();
      const frozenCanvasID = state.session ? state.session.canvas_id : canvasID;
      const selectedQuote =
        quote?.identity === identity ? quote.ref : undefined;
      command = {
        identity,
        sessionKey: crypto.randomUUID(),
        requestKey,
        ...(sid.current ? { sessionID: sid.current } : {}),
        draft: frozen,
        ...(selectedQuote ? { quote: selectedQuote } : {}),
        title: "新会话",
        sent: false,
        body: {
          request_id: requestKey,
          ...(frozenCanvasID ? { canvas_id: frozenCanvasID } : {}),
          ...(goalContract
            ? { goal_contract: structuredClone(goalContract) }
            : {}),
          input: structuredClone(mentioned.input),
          expected_execution_revision:
            activeRun?.snapshot.state.execution_revision ??
            state.session?.execution_revision ??
            0,
          manifest: {
            model_key: model.key,
            ...(autoMode ? { planning_mode: "auto" } : {}),
            media_preferences: structuredClone(settings.mediaPreferences ?? {}),
            params: {},
            ...skillManifest(settings.skills),
            ...(creationFlow.flow
              ? { creation_flow: structuredClone(creationFlow.flow) }
              : {}),
            ...(studioContext ? { studio_context: studioContext } : {}),
            ...(characterSheet
              ? { character_turnaround: structuredClone(characterSheet) }
              : {}),
            ...(creativeBriefID ? { creative_brief_id: creativeBriefID } : {}),
            ...(evidenceSource
              ? { project_evidence: citationPin(evidenceSource) }
              : {}),
            ...(shotField ? { shot_field: shotField } : {}),
            ...(mentioned.pin ? { canvas_references: mentioned.pin } : {}),
            ...(mentioned.referenceOnly ? { canvas_reference_only: true } : {}),
            ...(shotProduction
              ? { shot_production: structuredClone(shotProduction) }
              : {}),
            ...(canvasSelection
              ? { canvas_selection: structuredClone(canvasSelection) }
              : {}),
            ...(scriptEpisode ? { script_episode: { ...scriptEpisode } } : {}),
            ...(scriptExcerpt ? { script_excerpt: { ...scriptExcerpt } } : {}),
            ...(cardCount !== undefined ? { card_count: cardCount } : {}),
          },
          ...(selectedQuote ? { quoted_from: selectedQuote } : {}),
        },
      };
      pending.current = command;
    }
    flight.current = true;
    if (!command.body.retry_of_run_id) {
      // Never echo an expanded model prompt, quoted material or tool context.
      const text = draftText(command.draft).trim();
      if (text) command.outgoing = { text, sentAt: Date.now() };
    }
    const outgoing = command.outgoing;
    patch((old) => ({
      ...old,
      phase: "submitting",
      outgoing,
      canRetrySubmission: false,
      error: "",
    }));
    try {
      await submitPending(command, "send");
    } catch (error) {
      if (!current()) return;
      if (definiteRejection(error)) {
        pending.current = null;
        patch((old) => ({
          ...old,
          phase: "idle",
          outgoing: undefined,
          error:
            command.body.quoted_from?.shot &&
            error instanceof RequestError &&
            error.code === "conversation_reference_unavailable"
              ? shotUnavailable
              : message(error),
          ...(error instanceof RequestError &&
          error.code === "agent_authorization_blocked"
            ? { unresolved: ["original"] }
            : {}),
        }));
      } else {
        patch((old) => ({
          ...old,
          phase: "unknown",
          error: "发送结果待确认，正在查看状态。",
        }));
        try {
          await submitPending(command, "check");
        } catch {
          if (current())
            patch((old) => ({
              ...old,
              phase: "unknown",
              error: "连接已中断，草稿仅保留在本页。请先查看状态。",
            }));
        }
      }
    } finally {
      flight.current = false;
    }
  }
  async function loadOlderRuns() {
    if (!sid.current || !state.olderRuns) return;
    try {
      const page = await listAgentRuns(
        {
          pid: projectID,
          sid: sid.current,
          cursor: state.olderRuns,
          ...(includeOperations ? { include_operations: true } : {}),
        },
        { signal: signal.current ?? undefined },
      );
      if (current())
        patch((old) => ({
          ...old,
          timeline: Array.from(
            new Map(
              [...(page.timeline ?? []), ...old.timeline].map((item) => [
                item.id,
                item,
              ]),
            ).values(),
          ),
          summaries: [
            ...new Map(
              [...page.items, ...old.summaries].map((item) => [
                item.root_run_id,
                item,
              ]),
            ).values(),
          ].sort((a, b) => a.accepted_revision - b.accepted_revision),
          olderRuns: page.next_cursor,
        }));
    } catch (error) {
      if (current()) patch((old) => ({ ...old, error: message(error) }));
    }
  }
  async function loadOlderMessages(runID: string) {
    const older = state.runs[runID]?.older;
    if (!sid.current || !older) return;
    try {
      const page = await listAgentMessages(
        {
          pid: projectID,
          sid: sid.current,
          rid: runID,
          before: older.before,
          through: older.through,
        },
        { signal: signal.current ?? undefined },
      );
      if (current())
        patch((old) => {
          const run = old.runs[runID];
          if (!run || evidenceHidden(run.snapshot)) return old;
          const rest = { ...run };
          delete rest.older;
          return {
            ...old,
            runs: {
              ...old.runs,
              [runID]: {
                ...rest,
                messages: mergeMessages(run.messages, page.items),
                ...(page.next_cursor
                  ? {
                      older: {
                        before: page.next_cursor,
                        through: page.through,
                      },
                    }
                  : {}),
              },
            },
          };
        });
    } catch (error) {
      if (
        error instanceof RequestError &&
        error.status === 410 &&
        sid.current &&
        current()
      ) {
        try {
          const snapshot = await getAgentRun(
            { pid: projectID, sid: sid.current, rid: runID },
            { signal: signal.current ?? undefined },
          );
          if (current()) applyRun(requireRun(snapshot, sid.current), true);
          return;
        } catch (reloadError) {
          error = reloadError;
        }
      }
      if (current()) patch((old) => ({ ...old, error: message(error) }));
    }
  }
  async function quoteMessage(
    runID: string,
    messageID: string,
    selection?: ShotSelection,
  ) {
    const session = sid.current;
    if (!session || !writable || !current()) return;
    const request = ++quoteRequest.current;
    setReadingQuote(identity);
    const relevant = () =>
      request === quoteRequest.current && current() && session === sid.current;
    try {
      const value = await getAgentMessage(
        { pid: projectID, sid: session, rid: runID, messageId: messageID },
        { signal: signal.current ?? undefined },
      );
      if (!relevant()) return;
      if (
        value.run_id !== runID ||
        value.message_id !== messageID ||
        value.kind !== "assistant" ||
        !value.content?.trim()
      ) {
        patch((old) => ({
          ...old,
          error: "无法引用这条回复，请重新读取对话。",
        }));
        return;
      }
      const shot = selection
        ? await pinShot(value.content, selection)
        : undefined;
      if (!relevant()) return;
      if (selection && !shot) {
        patch((old) => ({ ...old, error: shotChanged }));
        return;
      }
      patch(clearShotError);
      setQuote({
        identity,
        ref: {
          run_id: runID,
          message_id: messageID,
          ...(shot ? { shot } : {}),
        },
        ...(selection ? { round: selection.round } : {}),
        text: value.content,
      });
    } catch (error) {
      if (relevant()) patch((old) => ({ ...old, error: message(error) }));
    } finally {
      if (relevant()) setReadingQuote(null);
    }
  }
  async function command(
    action: API.DecisionInput["action"],
    readOnly = false,
  ) {
    const runID = state.activeRunID,
      session = sid.current;
    if (
      !action ||
      !runID ||
      !session ||
      flight.current ||
      (!writable && !readOnly) ||
      !current()
    )
      return;
    const route = { pid: projectID, sid: session, rid: runID };
    const requestSignal = signal.current ?? undefined;
    const { isCurrent: inContext } = captureRequestContext();
    const isCurrent = () =>
      requestSignal === (signal.current ?? undefined) &&
      inContext() &&
      current();
    const deciding = action === "approve" || action === "reject";
    const proposal = deciding ? activeRun?.snapshot.state.proposal : undefined;
    const key = `${runID}/${action}`;
    let record = controlRequests.current.get(key);
    const replaying = Boolean(record?.awaitingReceipt);
    let admittedDecisionID: string | undefined;
    function report(feedback: ControlFeedback | null) {
      if (!isCurrent()) return;
      patch((old) => {
        if (
          old.denied ||
          old.activeRunID !== runID ||
          (feedback?.decisionID &&
            (feedback.decisionID !==
              old.control?.current_decision?.decision_id ||
              controlDeliverySettled(old.control?.delivery_status)))
        )
          return old;
        return { ...old, controlFeedback: feedback };
      });
    }
    function reportUnknown() {
      report({
        text: "控制回执暂未确认，请核对原任务。",
        requestAction: action,
      });
    }
    async function refreshProposal() {
      const next = await loadRun(route.rid);
      if (!isCurrent()) return;
      const replacement = next.state.proposal;
      const updated =
        replacement &&
        (replacement.proposal_id !== proposal?.proposal_id ||
          replacement.candidate_hash !== proposal?.candidate_hash ||
          replacement.authorization_revision !==
            proposal?.authorization_revision);
      report(
        next.state.status !== "waiting_approval"
          ? null
          : {
              text: updated
                ? "创作方案已更新，请核对后重新确认。"
                : "方案或报价已失效，请驳回后重新生成。",
            },
      );
    }
    async function readOriginal(original: ControlRequest) {
      const control = await readControl(
        { ...route, request_id: original.body.request_id },
        requestSignal,
      );
      if (
        !isCurrent() ||
        !confirmsControlCommand(control.request_decision, route, original.body)
      )
        return false;
      original.awaitingReceipt = false;
      original.decision =
        control.request_delivery_status === "superseded"
          ? undefined
          : control.request_decision;
      report(null);
      try {
        await loadRun(route.rid);
      } catch {
        // The Go receipt remains confirmed when the execution read is unavailable.
      }
      return true;
    }
    flight.current = true;
    try {
      if (record?.awaitingReceipt) {
        try {
          if (!(await readOriginal(record))) reportUnknown();
          return;
        } catch (error) {
          if (!isCurrent()) return;
          if (
            readOnly ||
            !(error instanceof RequestError && error.status === 404)
          ) {
            reportUnknown();
            return;
          }
          // A keyed 404 can also hide a run the actor cannot read.
          try {
            await readControl(route, requestSignal);
          } catch {
            reportUnknown();
            return;
          }
        }
      } else {
        if (readOnly) return;
        const fresh = await readControl(route, requestSignal);
        if (!isCurrent()) return;
        const status = mergeConversationControl(state.control, fresh);
        const superseded = status.delivery_status === "superseded";
        const knownProposal =
          !!proposal &&
          !!record?.decision &&
          record.body.proposal_id === proposal.proposal_id &&
          record.body.candidate_hash === proposal.candidate_hash &&
          !(
            superseded &&
            record.decision.decision_id === status.current_decision?.decision_id
          );
        if (
          (!superseded &&
            sameControlIntent(status.current_decision, action, proposal)) ||
          knownProposal
        ) {
          report(null);
          await loadRun(runID);
          return;
        }
        if (
          deciding &&
          (!proposal || activeRun?.snapshot.state.status !== "waiting_approval")
        )
          return;
        const revision =
          controlRevision(status) ??
          activeRun?.snapshot.state.authorization_revision ??
          1;
        if (proposal && proposal.authorization_revision !== revision) {
          await refreshProposal();
          return;
        }
        if (
          record?.body.expected_authorization_revision !== revision ||
          record.body.proposal_id !== proposal?.proposal_id ||
          record.body.candidate_hash !== proposal?.candidate_hash
        ) {
          record = {
            awaitingReceipt: false,
            body: {
              request_id: crypto.randomUUID(),
              action,
              expected_authorization_revision: revision,
              ...(proposal
                ? {
                    proposal_id: proposal.proposal_id,
                    candidate_hash: proposal.candidate_hash,
                  }
                : {}),
            },
          };
          controlRequests.current.set(key, record);
        }
      }
      if (!record || !isCurrent()) return;
      record.awaitingReceipt = true;
      try {
        const receipt = await commandAgentRun(route, record.body, {
          signal: requestSignal,
        });
        if (!isCurrent()) return;
        if (
          receipt?.delivery_status === "pending" &&
          confirmsControlCommand(receipt.decision, route, record.body)
        ) {
          record.awaitingReceipt = false;
          record.decision = receipt.decision;
          admittedDecisionID = receipt.decision?.decision_id;
          publishControl(route, {
            current_decision: receipt.decision,
            delivery_status: receipt.delivery_status,
          });
        }
      } catch (error) {
        if (!isCurrent()) return;
        if (definiteRejection(error)) {
          if (replaying) reportUnknown();
          else {
            record.awaitingReceipt = false;
            if (
              proposal &&
              error instanceof RequestError &&
              error.code === "agent_revision_conflict"
            ) {
              await refreshProposal();
            } else {
              report({ text: message(error) });
            }
          }
          return;
        }
      }
      try {
        if (await readOriginal(record)) return;
      } catch {
        // The original request remains available for the next verification.
      }
      if (admittedDecisionID) {
        report({
          text: "操作已提交，结果待确认。",
          decisionID: admittedDecisionID,
        });
      } else {
        reportUnknown();
      }
    } catch (error) {
      report({ text: message(error) });
    } finally {
      if (activeIdentity.current === identity) flight.current = false;
    }
  }
  useEffect(() => {
    const control = state.control,
      runID = state.activeRunID,
      session = state.sessionID;
    if (
      !control?.current_decision ||
      control.delivery_status !== "pending" ||
      !runID ||
      !session
    )
      return;
    const controller = new AbortController();
    // After the initial burst keep checking the original decision at a lower
    // rate. Returning to this tab can recover a late receipt without a reload.
    const fastChecks = 30;
    let timer: ReturnType<typeof setTimeout> | undefined,
      attempts = 0,
      checking = false;
    const poll = async () => {
      if (
        checking ||
        controller.signal.aborted ||
        (attempts >= fastChecks && document.hidden)
      )
        return;
      if (timer) clearTimeout(timer);
      checking = true;
      try {
        const status = await readControl(
          { pid: projectID, sid: session, rid: runID },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const settled =
          status.current_decision?.decision_id ===
            control.current_decision?.decision_id &&
          controlDeliverySettled(status.delivery_status);
        if (attempts < fastChecks || settled) await loadRun(runID);
        if (controller.signal.aborted || settled) return;
      } catch {
        if (controller.signal.aborted) return;
      } finally {
        checking = false;
      }
      if (++attempts === fastChecks)
        patch((old) =>
          old.denied ||
          old.activeRunID !== runID ||
          old.control?.current_decision?.decision_id !==
            control.current_decision?.decision_id ||
          controlDeliverySettled(old.control?.delivery_status)
            ? old
            : {
                ...old,
                controlFeedback: {
                  text: "操作已提交，结果待确认。",
                  decisionID: control.current_decision?.decision_id,
                },
              },
        );
      timer = setTimeout(
        () => void poll(),
        attempts < fastChecks ? 1000 : 15000,
      );
    };
    const resume = () => {
      if (attempts >= fastChecks) void poll();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    timer = setTimeout(() => void poll(), 1000);
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
    };
    // A new decision owns a new poll; snapshot updates must not restart its timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    identity,
    projectID,
    state.sessionID,
    state.activeRunID,
    state.control?.current_decision?.decision_id,
    state.control?.delivery_status,
    patch,
    readControl,
  ]);
  async function retry(runID: string) {
    const previous = state.runs[runID]?.snapshot;
    if (
      !previous?.input ||
      !canRegenerateConversationRun(previous) ||
      !previous.execution_available ||
      !canStartSubmission ||
      flight.current ||
      !current() ||
      !sid.current
    )
      return;
    const quote = previous.input.quote;
    const shot = quote && readQuotedShot(quote);
    if (shot === null || (shot && !quotedShotLabel(quote.text ?? "", shot))) {
      patch((old) => ({
        ...old,
        error: "无法核对原分镜，请重新选择。草稿已保留。",
      }));
      return;
    }
    const historySignal = signal.current;
    flight.current = true;
    try {
      const currentState = await getCurrentAgentSubmission(
        { pid: projectID, sid: sid.current },
        { signal: historySignal ?? undefined },
      );
      if (historySignal !== signal.current || !current()) return;
      if (currentState.unresolved_run_ids?.length) {
        patch((old) => ({
          ...old,
          unresolved: currentState.unresolved_run_ids!,
          error: "请先核对原任务的结果，再重新生成。",
        }));
        return;
      }
      const original = structuredClone(previous.input.draft);
      validatePromptDraft(original);
      const frozen: PendingInput = {
        identity,
        sessionKey: crypto.randomUUID(),
        sessionID: sid.current,
        requestKey: crypto.randomUUID(),
        draft: original,
        title: "",
        sent: false,
        body: {
          request_id: "",
          input: original,
          retry_of_run_id: runID,
          expected_execution_revision:
            activeRun?.snapshot.state.execution_revision ??
            state.session?.execution_revision ??
            previous.state.execution_revision,
          manifest: previous.manifest,
          ...(previous.manifest.goal_contract
            ? {
                goal_contract: structuredClone(previous.manifest.goal_contract),
              }
            : {}),
          ...(quote
            ? {
                quoted_from: {
                  run_id: quote.run_id,
                  message_id: quote.message_id,
                  shot,
                },
              }
            : {}),
        },
      };
      frozen.body.request_id = frozen.requestKey;
      pending.current = frozen;
      flight.current = true;
      patch((old) => ({ ...old, phase: "submitting", error: "" }));
      await submitPending(frozen, "send");
    } catch (error) {
      if (current()) {
        if (definiteRejection(error)) pending.current = null;
        patch((old) => ({
          ...old,
          error: message(error),
          phase: definiteRejection(error) ? "idle" : "unknown",
        }));
      }
    } finally {
      flight.current = false;
    }
  }
  return {
    ownerKey,
    draft,
    changeDraft,
    quote: quote?.identity === identity ? quote : null,
    quotePending,
    clearQuote,
    settings,
    changeSettings,
    models: state.models,
    modelCatalogLoading: state.modelCatalogLoading,
    modelCatalogError: state.modelCatalogError,
    ownedSkills: state.skills.filter((skill) => skill.owned),
    refreshSkillCatalog: (onOpen = false) => {
      if (
        onOpen &&
        (state.skillsLoading ||
          (!state.skillCatalogError &&
            state.skillsLoadedAt &&
            Date.now() - state.skillsLoadedAt < 30000))
      )
        return;
      setSkillRefreshKey((key) => key + 1);
    },
    retryModelCatalog: () => setModelRefreshKey((key) => key + 1),
    model,
    autoMode,
    referenceModel: automatic?.referenceModel ?? model,
    methodFixed: !!requiredPin || !!creationFlow.flow,
    creationFlow:
      canvasID && authorized && !independent ? creationFlow : undefined,
    skills: requiredPackage
      ? requiredPin
        ? [requiredPin]
        : []
      : availableSkills,
    skillsLoading: state.skillsLoading,
    skillCatalogError: state.skillCatalogError,
    session: state.session,
    sessionID: state.sessionID,
    summaries: state.summaries,
    timeline: state.timeline,
    runs: state.summaries
      .map((item) => state.runs[item.root_run_id])
      .filter((item): item is ConversationRun => !!item),
    failedHistory: state.failedHistory,
    runMap: state.runs,
    activeRunID: state.activeRunID,
    active: !!active,
    stopping,
    control: state.control,
    phase: state.phase,
    outgoing:
      !state.denied &&
      state.historyStatus !== "unavailable" &&
      (state.phase === "submitting" ||
        (state.phase === "idle" && active && !activeRun && !state.error))
        ? state.outgoing
        : undefined,
    canRetrySubmission: state.canRetrySubmission,
    historyLoading: state.historyStatus === "loading",
    retryHistory: historyUnavailable
      ? () => setRefreshKey((n) => n + 1)
      : undefined,
    checkingSubmission: state.checkingSubmission,
    error: state.controlFeedback?.text ?? state.error,
    connection: state.connection,
    unresolved: state.unresolved,
    verifyingCompletion,
    denied: state.denied,
    canStartSubmission,
    canvasMentions: activeCanvasMentions,
    canvasDraft,
    canvasMentionError: mentionError,
    canSend: allowed.allowed,
    sendReason: allowed.reason,
    referenceProblem:
      "referenceProblem" in allowed ? allowed.referenceProblem : undefined,
    hasOlderRuns: !!state.olderRuns,
    evidenceSource,
    refreshEvidence: () => {
      setSelection(null);
      patch((old) => ({
        ...old,
        runs: {},
        failedHistory: [],
        summaries: [],
        timeline: [],
        historyStatus: "loading",
      }));
      setRefreshKey((n) => n + 1);
    },
    selectEvidence: (source: ProjectSource | null) =>
      setSelection(source ? { identity, source } : null),
    send,
    stop: () => command("stop"),
    command,
    retry,
    loadRun: async (runID: string) => {
      const previous = state.runs[runID]?.snapshot;
      const requestSignal = signal.current ?? undefined;
      const { isCurrent: inContext } = captureRequestContext();
      const isCurrent = () =>
        requestSignal === (signal.current ?? undefined) &&
        inContext() &&
        current();
      try {
        const next = await loadRun(runID);
        if (
          isCurrent() &&
          previous &&
          isApprovalOutcomeUnknown(previous.state) &&
          !isApprovalOutcomeUnknown(next.state)
        ) {
          const submission = await getCurrentAgentSubmission(
            { pid: projectID, sid: next.session_id },
            { signal: requestSignal },
          );
          if (isCurrent())
            patch((old) => ({
              ...old,
              unresolved: submission.unresolved_run_ids ?? [],
            }));
        }
      } catch (error) {
        if (isCurrent()) patch((old) => ({ ...old, error: message(error) }));
      }
    },
    loadOlderRuns,
    loadOlderMessages,
    quoteMessage,
    refresh: () => {
      const pendingInput = pending.current;
      if (!pendingInput) {
        if (state.controlFeedback?.requestAction)
          void command(state.controlFeedback.requestAction, true);
        else setRefreshKey((n) => n + 1);
        return;
      }
      if (flight.current) return;
      flight.current = true;
      patch((old) => ({
        ...old,
        checkingSubmission: true,
        canRetrySubmission: false,
      }));
      void submitPending(pendingInput, "check")
        .catch(() => {
          if (current())
            patch((old) => ({
              ...old,
              phase: "unknown",
              error: "暂时无法查看状态，草稿仅保留在本页。",
            }));
        })
        .finally(() => {
          if (!current()) return;
          flight.current = false;
          patch((old) => ({ ...old, checkingSubmission: false }));
        });
    },
  };
}
