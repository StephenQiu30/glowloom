"use client";
import { Typeset } from "@/components/ui/typeset";
import { cn } from "cn";
import {
  EpisodePrompt,
  hasReviewSkill,
  ReviewNext,
  type StudioEpisodes,
} from "./studio-episodes";
import { TurnSkills } from "./turn-skills";
import { ConversationNavigation } from "./conversation-navigation";
import { StudioSceneProgress } from "./studio-scene-progress";
import { studioReceipts } from "./studio-receipts";
import { conversationTimeline, dayLabel } from "./conversation-timeline";
import { StudioDraftText } from "./studio-reply";
import {
  noFilter,
  filterLabel,
  type ConversationFilter,
} from "./conversation-filter";
import type { DirectReuse } from "./conversation-direct-composer";
import { Sources } from "@/components/ui/assistant-ui/elements/sources";
import { replyCitations, webSources } from "./web-sources";
import { RunInputQueue } from "./run-input-queue";
import { ConversationReply, ReplyQuote } from "./conversation-reply";
import { readQuotedShot, type ShotSelection } from "./shot-quote";
import { readCanvasAdmission, useCanvasQuoteReview } from "./canvas-approval";
import { conversationTurn } from "./conversation-turn";
import {
  appliedSkills,
  pendingInteraction,
  repeatsShotTitles,
} from "./conversation-live";
import { readScreenplay, ScreenplayReply } from "./screenplay-reply";
import { appendConversationDraft } from "./run-input-composer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import Link from "next/link";
import { isProjectID } from "@/components/projects/project";
import { RunInteractionCard } from "./run-interaction-card";
import { SceneTimelineAction } from "./scene-timeline-action";
import { TurnaroundCandidate, TurnaroundResults } from "./turnaround-candidate";
import {
  assetRequestNotSent,
  stagedAssetFailure,
  stagedDelivery,
} from "./asset-delivery";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { AssetDraftAction } from "./asset-draft-action";
import { ShotDraftActions } from "./shot-video-action";
import { readShotProposals, ShotFieldProposal } from "./shot-field-proposal";
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
} from "react";
import { SceneControls, continueSceneDraft } from "./scene-controls";
import { StoryboardReply } from "./storyboard-reply";
import {
  BookOpen,
  ChevronDown,
  ClipboardCheck,
  LayoutGrid,
  RefreshCw,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardTitle,
} from "@/components/ui/card";
import { ApprovalCard } from "@/components/ui/assistant-ui/elements/approval-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { QuoteReply } from "@/components/ui/assistant-ui/elements/quote-reply";
import {
  ChatPanelAssistantMessage,
  ChatPanelUserMessage,
} from "@/components/ui/assistant-ui/elements/chat-panel";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import {
  ConversationActivity,
  ConversationPending,
  runStatusLabels,
} from "./conversation-activity";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { Attachment, AttachmentMedia } from "@/components/ui/attachment";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { TaskDetail } from "@/components/generation/task-detail";
import { formatCreditMicros } from "@/components/billing/credit-amount";
import { QuoteCostDetail } from "@/components/generation/quote-cost-detail";
import { creationModeLabel } from "@/components/generation/creation-contract";
import {
  creditAuthorization,
  money,
  requiresReferenceQuote,
} from "@/components/generation/contracts";
import type { ConversationController } from "./use-conversation";
import {
  draftText,
  evidenceHidden,
  explicitlyStopped,
  terminalStatuses,
  isApprovalOutcomeUnknown,
  canRegenerateConversationRun,
  operationBatchCandidateKind,
  readCanvasSceneApplied,
  readCompletedOperationIds,
  orderedBatchOperationIds,
  readMemoryUpdates,
  readOperationBatch,
  readTurnaroundTargets,
  readShotDeliveryProposal,
  readTaskPlan,
  requestedSkills,
  runFailure,
  shotDeliveryCandidateKind,
  type ConversationCanvasSceneSync,
} from "./conversation-state";
import { inputIssue } from "./input-issue";
import { PreferenceReceipt } from "./preference-receipt";
import { ConversationProduction } from "./conversation-production";
import { ConversationResults } from "./conversation-result";
import {
  projectSources,
  reviewContinuation,
  reviewFollowUps,
  sourceLabel,
  type ProjectSource,
} from "./project-citation";
import { readFlowNodes } from "./creation-flow";

const evidenceChangedMessage =
  "之前使用的项目证据已变更或不可访问。请新建会话并选择当前来源。";

// Recovery and cost outcomes must survive the compact view. Use only
// user-facing explanations, never an upstream error code or exception.
function failureNotice(
  code: unknown,
  reason: unknown,
  drama: boolean,
  library: boolean,
) {
  switch (code) {
    case "domain_contract_mismatch":
      if (reason === "分镜格式不完整，未写入画布。请重试。")
        return "分镜格式不完整，未写入画布。";
      if (reason === "镜头数量与要求不符，未写入画布。请重试。")
        return "镜头数量与要求不符，未写入画布。";
      return;
    case "conversation_reference_unavailable":
      return "历史参考当前不可访问。请核对权限，或新建对话。";
    case "provider_pre_send_failed":
      if (library) return assetRequestNotSent;
      return drama
        ? "本次模型请求未发出。可在「模型与偏好」切换对话模型后再发送。"
        : "本次模型请求未发出，可切换对话模型后再发送。";
    case "insufficient_funds":
      return "可用积分不足，请核对余额和冻结积分后重试。";
    case "agent_budget_exceeded":
      return "未提交生成，请核对报价后重试。";
    case "operation_not_admitted":
      return "本次生成未派单，未扣除生成积分。请核对方案后重新报价。";
    case "project_memory_changed":
      return "项目约定已变更。请新建会话，按当前约定继续创作。";
    case "project_evidence_changed":
      return evidenceChangedMessage;
  }
}

type QuoteDraft = { source: string; prompt: string; shot?: ShotSelection };

// Library runs store a generated extraction template in the authorized input.
// Keep its instructions out of both the bubble and the turn navigator.
function turnInput(snapshot: API.RunSnapshot) {
  const text = snapshot.input?.plain_text ?? "";
  if (snapshot.manifest?.asset_delivery !== "library") return text;
  const episode = /^提取本场制作资产。只依据(第\d+集)选文。/u.exec(text)?.[1];
  return episode &&
    text.includes("只输出一个紧凑 JSON 对象，只含 reply 和非空 cards。")
    ? `提取${episode}的角色、场景和道具。`
    : text;
}

export type PanelTask = {
  open: boolean;
  navigation?: number;
  content: React.ReactNode;
};

// Keep the task mounted across history loads and disclosure changes. Its
// controller owns a running request, so remounting it would cancel that request.
function PanelTaskMessage({ open, navigation, content }: PanelTask) {
  const { scrollToMessage } = useMessageScroller();
  const item = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = item.current;
    if (!open || !node) return;
    const viewport = node.closest<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    );
    if (!viewport) return;
    let aligned: number;
    const reveal = () => {
      scrollToMessage("studio-task", {
        align: "start",
        behavior: "instant",
        scrollMargin: 12,
      });
      aligned = viewport.scrollTop;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    // Older replies can grow above the task as they load. Follow those
    // changes only until the reader moves away from the requested position.
    const observer = new ResizeObserver(() => {
      if (Math.abs(viewport.scrollTop - aligned) >= 1) return;
      const card = node.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      if (card.top > bounds.top + 13 && card.bottom > bounds.bottom) reveal();
    });
    observer.observe(node);
    const messages = node.closest('[data-slot="message-scroller-content"]');
    if (messages) observer.observe(messages);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [open, navigation, scrollToMessage]);
  return (
    <MessageScrollerItem
      ref={item}
      messageId="studio-task"
      scrollAnchor={open}
      className="has-[article:empty]:hidden"
    >
      <ChatPanelAssistantMessage>{content}</ChatPanelAssistantMessage>
    </MessageScrollerItem>
  );
}

export function ConversationThread({
  panelTask,
  conversation: c,
  actionRef,
  drama = false,
  scriptEpisodes,
  standalone = false,
  panelAttribution = false,
  canEditDraft = true,
  onReuseDraft,
  filter = noFilter,
  onClearFilter,
  onDirectSettled,
  onEditOperation,
  projectID,
  writable = false,
  onUseReply,
  onOpenEpisode,
  onOpenCanvasScene,
  onAdoptResult,
  onAdoptText,
  onReference,
  onFocusComposer,
  onOpenSource,
  replyAction,
  displayInput,
  onDraftProjectMemory,
  onOpenPersonalMemory,
  useReplyLabel = "作为剧本草稿",
}: {
  panelTask?: PanelTask;
  conversation: ConversationController;
  actionRef?: React.Ref<HTMLDivElement>;
  drama?: boolean;
  scriptEpisodes?: StudioEpisodes;
  standalone?: boolean;
  panelAttribution?: boolean;
  canEditDraft?: boolean;
  onReuseDraft?: (draft: ConversationController["draft"]) => void;
  filter?: ConversationFilter;
  onClearFilter?: () => void;
  onDirectSettled?: (id: string) => void;
  onEditOperation?: (request: DirectReuse) => void;
  projectID: string;
  writable?: boolean;
  onUseReply?: (text: string) => void;
  onFocusComposer?: () => void;
  onOpenSource?: (source: ProjectSource) => void;
  onOpenEpisode?: (id: string) => void;
  onOpenCanvasScene?: (scene: ConversationCanvasSceneSync) => void;
  onAdoptResult?: (
    id: string,
    kind: string,
    revision?: number,
  ) => Promise<void> | void;
  onReference?: (
    assetID: string,
    kind: "image" | "video",
    revision?: number,
  ) => Promise<void>;
  onAdoptText?: (operationID: string, outputID: string) => Promise<void> | void;
  replyAction?: (text: string, input?: API.AuthorizedInput) => React.ReactNode;
  displayInput?: (text: string) => string;
  onDraftProjectMemory?: (text: string) => void;
  onOpenPersonalMemory?: () => void;
  useReplyLabel?: string;
}) {
  const [prompts, setPrompts] = useState(
    () => new Map<string, string | null>(),
  );
  const onPrompt = useCallback((id: string, text: string | null) => {
    setPrompts((current) =>
      current.get(id) === text ? current : new Map(current).set(id, text),
    );
  }, []);
  const { rows, earlier, pending, unavailable, protectedItems } =
    conversationTimeline(c, filter, prompts);
  const roundName = (turn?: number) =>
    turn ? `${c.hasOlderRuns ? "已加载的" : ""}第 ${turn} 轮` : undefined;
  const roundByRun = new Map(
    rows.flatMap(({ entry, turn }) =>
      entry.kind === "agent" ? [[entry.id, roundName(turn)] as const] : [],
    ),
  );
  const turns = drama
    ? rows.flatMap(({ entry, visible, turn }) => {
        if (!visible || entry.kind !== "agent" || !turn) return [];
        const snapshot = c.runMap[entry.id]?.snapshot;
        if (!snapshot || evidenceHidden(snapshot)) return [];
        // Only the same authorized input shown in the bubble can appear in a preview.
        const input = snapshot.input;
        const visibleText = turnInput(snapshot);
        const preview =
          (input && !snapshot.history_incomplete
            ? (displayInput?.(visibleText) ?? visibleText)
                .trim()
                .replace(/\s+/gu, " ")
                .slice(0, 120)
            : "") ||
          (input?.media_pins?.length ? "已添加参考素材" : "查看本轮对话");
        return [{ id: entry.id, label: roundName(turn)!, preview }];
      })
    : [];
  // History is fetched in parallel. A single pending row keeps the last
  // answer in view and avoids a stack of identical live regions.
  const pendingRow = rows.findLast(
    ({ entry }) =>
      entry.kind === "agent" &&
      !c.runMap[entry.id] &&
      !c.failedHistory?.includes(entry.id),
  );
  const navigate = turns.length > 1;
  const search = filterLabel(filter);
  // Replacing a placeholder can leave the same number of DOM children.
  // The scroller then locates the first unhandled anchor. Older turns must
  // never pull the reader back when a new answer starts.
  const outgoing = c.outgoing;
  const anchor =
    !panelTask?.open && !search && !outgoing && c.phase !== "submitting"
      ? rows.findLast((row) => row.visible)?.entry
      : undefined;
  const [reading, setReading] = useState(false);
  const loadingEarlier = useRef(false);
  async function readEarlier(runID?: string) {
    if (loadingEarlier.current) return;
    loadingEarlier.current = true;
    setReading(true);
    try {
      if (runID) await c.loadOlderMessages(runID);
      else await c.loadOlderRuns();
    } finally {
      loadingEarlier.current = false;
      setReading(false);
    }
  }
  const pendingQuote = useRef<{
    trigger: HTMLButtonElement;
    run: string;
    message: string;
    draft?: QuoteDraft;
  } | null>(null);
  function insertDraft(text: string) {
    appendConversationDraft(c, text);
    onFocusComposer?.();
  }
  const canSelectShot =
    writable &&
    canEditDraft &&
    c.canStartSubmission &&
    !c.quote &&
    !c.quotePending &&
    !c.canvasDraft?.task &&
    !c.canvasDraft?.nodes.length &&
    !!c.draft;
  const canPrefill =
    canSelectShot &&
    !c.draft.references.length &&
    !c.draft.document.content.some((p) => p.content?.length);
  const followUps =
    drama && scriptEpisodes && canPrefill && !c.active
      ? reviewFollowUps(
          rows.flatMap(({ entry }) => {
            const snapshot =
              entry.kind === "agent" && c.runMap[entry.id]?.snapshot;
            return snapshot ? [snapshot] : [];
          }),
          scriptEpisodes.episodes,
        )
      : undefined;
  function quoteReply(
    trigger: HTMLButtonElement,
    run: string,
    message: string,
    draft?: QuoteDraft,
  ) {
    pendingQuote.current = { trigger, run, message, draft };
    if (draft?.shot) void c.quoteMessage(run, message, draft.shot);
    else void c.quoteMessage(run, message);
  }
  const focusQuote = useEffectEvent(() => onFocusComposer?.());
  const prepareQuote = useEffectEvent((draft: QuoteDraft) => {
    if (
      !writable ||
      !canEditDraft ||
      !c.canStartSubmission ||
      c.quote?.text.trim() !== draft.source.trim()
    )
      return;
    if (
      c.draft.references.length ||
      c.draft.document.content.some((p) => p.content?.length)
    ) {
      if (draft.shot) focusQuote();
      return;
    }
    insertDraft(draft.prompt);
  });
  useEffect(() => {
    const pending = pendingQuote.current;
    if (!pending || !c.quote) return;
    if (
      pending.run !== c.quote.ref.run_id ||
      pending.message !== c.quote.ref.message_id
    )
      return;
    pendingQuote.current = null;
    if (pending.draft) return prepareQuote(pending.draft);
    if (document.activeElement === pending.trigger) focusQuote();
  }, [c.quote]);
  const taskOnly = !!panelTask && !rows.length && !outgoing;
  const idle = taskOnly && !panelTask.open;
  const thread = (
    <MessageScrollerProvider
      autoScroll={!panelTask?.open}
      defaultScrollPosition={taskOnly ? "start" : "end"}
    >
      {search && (
        <div className="mx-auto flex w-full max-w-[var(--conversation-column,100%)] flex-wrap items-center gap-2 py-1 text-xs text-muted-foreground">
          <Typeset as="span" className="max-w-44 truncate" title={search}>
            {search}
          </Typeset>
          <span role="status">
            {pending
              ? "正在搜索…"
              : unavailable
                ? "部分记录暂不可读取"
                : rows.some((row) => row.visible)
                  ? ""
                  : c.hasOlderRuns || earlier.length
                    ? "当前记录无匹配"
                    : "没有匹配的记录"}
          </span>
          {protectedItems && (
            <Typeset as="span">保留处理中和待确认的任务</Typeset>
          )}
          {!!(c.hasOlderRuns || earlier.length) && (
            <Button
              size="sm"
              variant="ghost"
              disabled={reading}
              onClick={() => void readEarlier(earlier[0])}
            >
              {reading ? "正在读取…" : "搜索更早内容"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClearFilter}>
            清除筛选
          </Button>
        </div>
      )}
      <MessageScroller
        className={cn(
          idle ? "h-auto flex-none" : "flex-1",
          navigate && "flex-row",
        )}
      >
        {navigate && (
          <ConversationNavigation
            turns={turns}
            showEarlier={
              !!c.hasOlderRuns &&
              !search &&
              rows.find((row) => row.visible)?.entry.id === turns[0]?.id
            }
          />
        )}
        <MessageScrollerViewport
          className={cn(navigate && "flex-1", idle && "h-auto")}
          aria-label="对话消息"
          preserveScrollOnPrepend
        >
          <MessageScrollerContent
            // Keep short exchanges together. The latest turn still anchors
            // long replies, but cannot scroll earlier messages off an empty page.
            spacerClassName={
              standalone || panelTask?.open ? "max-h-0" : undefined
            }
            className={
              idle
                ? "min-h-0 px-4"
                : drama
                  ? cn(
                      "mx-auto w-full gap-4 pt-4 pb-6",
                      navigate ? "ps-1 pe-4" : "px-5",
                    )
                  : standalone
                    ? "mx-auto w-full max-w-[var(--conversation-column,100%)] gap-4 pt-6 pb-14 sm:gap-5"
                    : "mx-auto w-full max-w-[var(--conversation-column,100%)] gap-4 pt-4 pb-10"
            }
          >
            {c.hasOlderRuns && !search ? (
              <MessageScrollerItem messageId="load-older">
                <Button
                  variant="ghost"
                  disabled={reading}
                  onClick={() => void readEarlier()}
                >
                  {reading ? "正在读取…" : "加载更早对话"}
                </Button>
              </MessageScrollerItem>
            ) : null}
            {rows.map(({ entry, visible, heading, turn }, rowIndex) => {
              const dateHeading =
                standalone && heading ? (
                  <Marker role="heading" aria-level={3} className="mb-5">
                    <MarkerContent>{heading}</MarkerContent>
                  </Marker>
                ) : null;
              if (entry.kind !== "agent") {
                const type = entry.kind;
                return (
                  <MessageScrollerItem
                    key={"media/" + entry.id}
                    messageId={"media/" + entry.id}
                    scrollAnchor={entry === anchor}
                    className={visible ? "" : "hidden"}
                  >
                    {dateHeading}
                    <TaskDetail
                      id={entry.id}
                      projectID={projectID}
                      presentation="workspace"
                      resultActions
                      onSettled={onDirectSettled}
                      onHistoryPrompt={onPrompt}
                      onReference={onReference}
                      onReuse={
                        onEditOperation
                          ? (task) =>
                              onEditOperation({ type, task, review: false })
                          : undefined
                      }
                      onRegenerate={
                        onEditOperation
                          ? (task) =>
                              onEditOperation({ type, task, review: true })
                          : undefined
                      }
                    />
                  </MessageScrollerItem>
                );
              }
              if (!visible) return null;
              const summary = entry.summary;
              const run = c.runMap[summary.root_run_id];
              if (
                !run &&
                !c.failedHistory?.includes(summary.root_run_id) &&
                entry !== pendingRow?.entry
              )
                return null;
              if (!run)
                return (
                  <MessageScrollerItem
                    messageId={summary.root_run_id}
                    key={summary.root_run_id}
                  >
                    {c.failedHistory?.includes(summary.root_run_id) ? (
                      <ErrorState
                        title="无法读取这轮对话"
                        detail="请重试加载历史消息。"
                        retrying={false}
                        onRetry={() => void c.loadRun(summary.root_run_id)}
                      />
                    ) : (
                      <ConversationPending
                        label="正在读取对话"
                        announce={!!c.activeRunID && !c.runMap[c.activeRunID]}
                      />
                    )}
                  </MessageScrollerItem>
                );
              const s = run.snapshot,
                state = s.state,
                latest = c.activeRunID === s.root_run_id;
              if (evidenceHidden(s))
                return (
                  <MessageScrollerItem
                    key={s.root_run_id}
                    messageId={s.root_run_id}
                  >
                    <Marker role="status">
                      <MarkerContent>{evidenceChangedMessage}</MarkerContent>
                    </Marker>
                  </MessageScrollerItem>
                );
              const recorded: unknown = s.events?.findLast(
                (e) => e.event_type === "run.completed",
              )?.payload.project_evidence;
              const sources = s.history_incomplete
                ? []
                : projectSources(recorded);
              const sceneProgress = s.events?.findLast(
                (e) => e.event_type === "episode.scene.completed",
              )?.payload;
              const episode =
                s.manifest?.script_episode?.episode_id ??
                s.events?.findLast((e) => e.event_type === "run.completed")
                  ?.payload.episode_storyboard?.episode_id ??
                sceneProgress?.episode_id;
              const failedEvent = runFailure(s);
              const domain =
                s.events?.find((e) => e.event_type === "run.accepted")?.payload
                  .domain_snapshot?.contract ??
                s.manifest?.domain_snapshot?.contract;
              const issue = inputIssue(failedEvent?.input_issue);
              const evidenceFailure =
                !issue &&
                failedEvent &&
                (s.manifest?.project_evidence ||
                  domain?.output?.type === "evidence-review" ||
                  (Array.isArray(s.manifest?.builtin_skills) &&
                    s.manifest.builtin_skills.some(
                      (skill: unknown) =>
                        typeof skill === "object" &&
                        skill !== null &&
                        "name" in skill &&
                        typeof skill.name === "string" &&
                        c.skills.find((k) => k.builtin_name === skill.name)
                          ?.delivery_kind === "evidence-review",
                    ))) &&
                typeof failedEvent.reason === "string"
                  ? failedEvent.reason
                  : undefined;
              const web =
                evidenceFailure || s.history_incomplete
                  ? []
                  : webSources(s.events);
              const citations = replyCitations(web, sources, onOpenSource);
              const episodeFailure =
                failedEvent && isProjectID(episode)
                  ? (failedEvent.code === "domain_contract_mismatch" ||
                      failedEvent.code === "domain_dependency_unavailable") &&
                    typeof failedEvent.reason === "string" &&
                    /[\u3400-\u9fff]/.test(failedEvent.reason)
                    ? failedEvent.reason
                    : "整集分镜已中断，可返回工作室查看已完成的场次。"
                  : undefined;
              const failureCode = failedEvent?.code;
              const library = s.manifest?.asset_delivery === "library";
              const reviewFailure =
                drama &&
                state.status === "failed" &&
                hasReviewSkill(s.manifest) &&
                (failureCode === "execution_failed" ||
                  failureCode === "provider_pre_send_failed");
              const failure =
                state.status === "failed"
                  ? library && failureCode === "domain_contract_mismatch"
                    ? stagedAssetFailure(
                        failedEvent?.reason ?? state.failure?.reason,
                      )
                    : (failureNotice(
                        failureCode,
                        failedEvent?.reason,
                        !!drama,
                        library,
                      ) ??
                      issue?.description ??
                      evidenceFailure ??
                      episodeFailure ??
                      (reviewFailure
                        ? "本轮审稿未完成。可在「模型与偏好」切换对话模型后再发送。"
                        : undefined))
                  : undefined;
              const previousFlow = readFlowNodes(s.manifest?.creation_flow);
              const selected = requestedSkills(s.manifest, c.skills ?? []);
              const skillLabels =
                typeof domain?.title === "string"
                  ? [domain.title]
                  : selected.map((k) => k.name);
              const reuseSkill =
                writable && canEditDraft && !s.history_incomplete
                  ? onFocusComposer
                  : undefined;
              const questionID = latest ? pendingInteraction(s) : undefined;
              const unknownApproval = isApprovalOutcomeUnknown(state);
              const needsReconciliation =
                state.status === "needs_reconciliation" ||
                (state.status === "failed" &&
                  c.unresolved.includes(s.root_run_id));
              const stopped = explicitlyStopped(s);
              const runLabel =
                unknownApproval || needsReconciliation
                  ? "原任务提交结果待核对"
                  : latest && c.stopping
                    ? "正在停止"
                    : questionID
                      ? "等待回复"
                      : stopped
                        ? "已停止"
                        : (failure ??
                          runStatusLabels[state.status] ??
                          "正在同步状态");
              const {
                messages,
                rows: turnRows,
                hasReply,
                streaming,
              } = conversationTurn(run);
              const completedPayload = s.events?.findLast(
                (e) => e.event_type === "run.completed",
              )?.payload;
              const persistedScenePayload = completedPayload?.canvas_scene;
              const persistedMemoryUpdates = readMemoryUpdates(
                completedPayload?.memory_updates,
              );
              const memoryUpdates =
                run.memoryUpdates && run.memoryUpdates.length > 0
                  ? run.memoryUpdates
                  : persistedMemoryUpdates;
              const taskPlan =
                run.taskPlan ?? readTaskPlan(completedPayload?.task_plan);
              const approvedOrder = orderedBatchOperationIds(
                completedPayload,
                s.events?.findLast((e) => e.event_type === "approval.required")
                  ?.payload ?? state.proposal,
              );
              const completedOperationIds =
                approvedOrder ?? readCompletedOperationIds(completedPayload);
              // The Agent has submitted the order. Only its task card knows
              // whether the provider actually delivered a result.
              const status =
                drama &&
                runLabel === runStatusLabels.completed &&
                completedOperationIds.length
                  ? "已提交生成任务"
                  : runLabel;
              const targets = readTurnaroundTargets(
                s.manifest?.character_turnaround,
              );
              const attachRoles =
                !!approvedOrder &&
                !!targets &&
                targets.length > 1 &&
                targets.length === approvedOrder.length &&
                [
                  "completed",
                  "needs_reconciliation",
                  "waiting_delivery",
                ].includes(state.status);
              const canvasScene =
                run.lastCanvasScene ??
                (persistedScenePayload &&
                typeof persistedScenePayload === "object" &&
                !Array.isArray(persistedScenePayload)
                  ? readCanvasSceneApplied(
                      persistedScenePayload as Record<string, unknown>,
                    )
                  : undefined);
              const completed = state.status === "completed";
              const interrupted =
                !completed && terminalStatuses.has(state.status);
              const next = rows[rowIndex + 1];
              const following =
                completed &&
                !latest &&
                !s.history_incomplete &&
                !completedPayload?.truncated &&
                next?.visible &&
                next.entry.kind === "agent"
                  ? c.runMap[next.entry.id]?.snapshot
                  : undefined;
              const methods = appliedSkills(s.events, c.skills ?? []);
              const screenplay =
                !!c.canvasMentions &&
                completed &&
                !s.history_incomplete &&
                !completedPayload?.truncated &&
                methods.some(
                  (method) => method.builtin_name === "short-drama-write",
                );
              const allowReviewDraft =
                drama &&
                completed &&
                hasReply &&
                canPrefill &&
                !c.active &&
                !completedPayload?.truncated;
              const gaps = allowReviewDraft
                ? (followUps?.pending.get(s.root_run_id) ?? [])
                : [];
              const continuation =
                allowReviewDraft && latest
                  ? (reviewContinuation(
                      s,
                      completedPayload?.review_continuation,
                      sources,
                    ) ??
                    (followUps?.recent?.run === s.root_run_id
                      ? followUps.recent.resume
                      : undefined))
                  : undefined;
              const shotChanges = completed ? readShotProposals(s) : null;
              const changedCanvas = shotChanges?.[0]?.change.canvas_id;
              const changedNode =
                shotChanges?.length === 1 &&
                c.canvasMentions?.canvasID === changedCanvas
                  ? c.canvasMentions?.nodes.find(
                      (node) => node.id === shotChanges[0].change.node_id,
                    )
                  : undefined;
              const boardReply =
                canvasScene?.storyboard &&
                (!c.canvasMentions ||
                  c.canvasMentions.canvasID === canvasScene.canvasId) ? (
                  <StoryboardReply
                    key={JSON.stringify([
                      s.root_run_id,
                      canvasScene.canvasId,
                      c.session?.scope_id,
                    ])}
                    scene={canvasScene}
                    canvas={c.canvasMentions}
                    scopeID={c.session?.scope_id}
                    projectID={projectID}
                    sessionID={s.session_id}
                    runID={s.root_run_id}
                    focus={onOpenCanvasScene}
                    writable={writable}
                    selected={c.canvasDraft?.nodes.map((n) => n.id)}
                    edit={
                      c.canvasDraft &&
                      writable &&
                      c.canStartSubmission &&
                      c.phase === "idle" &&
                      !c.canvasDraft?.task &&
                      !c.canvasDraft?.error &&
                      !c.draft.references.length &&
                      !c.draft.document.content.some((p) => p.content?.length)
                        ? c.canvasDraft?.editShot
                        : undefined
                    }
                    onFocusComposer={onFocusComposer}
                  />
                ) : null;
              const noOutput =
                completed &&
                !hasReply &&
                !run.messages.some((part) => part.kind === "operation") &&
                !completedOperationIds.length &&
                !state.production &&
                !canvasScene &&
                !episode &&
                !memoryUpdates.length &&
                !s.manifest?.character_turnaround;
              const inlineRetry = completed && messages.length > 0;
              const actionAvailable = Boolean(
                questionID ||
                (state.status === "waiting_approval" && state.proposal),
              );
              const retryLabel =
                reviewFailure || failureCode === "provider_pre_send_failed"
                  ? "原模型重试"
                  : "重新生成";
              const retryAction =
                !needsReconciliation &&
                issue?.retry !== false &&
                canRegenerateConversationRun(s) &&
                s.input &&
                !s.input.references_unavailable &&
                failureCode !== "conversation_reference_unavailable" &&
                failureCode !== "project_memory_changed" &&
                failureCode !== "project_evidence_changed" ? (
                  <Button
                    variant={inlineRetry ? "ghost" : "secondary"}
                    size={inlineRetry ? "icon-sm" : "sm"}
                    aria-label={retryLabel}
                    title={retryLabel}
                    className={
                      inlineRetry
                        ? "max-md:size-11 pointer-coarse:size-11"
                        : "pointer-coarse:min-h-11"
                    }
                    disabled={
                      !writable ||
                      !c.canStartSubmission ||
                      !s.execution_available
                    }
                    onClick={() => void c.retry(s.root_run_id)}
                  >
                    <RefreshCw
                      data-icon={inlineRetry ? undefined : "inline-start"}
                    />
                    {!inlineRetry && retryLabel}
                  </Button>
                ) : null;
              const visibleText = turnInput(s);
              // This is an edit of the visible request, not a replay of the
              // derived goal. A quoted or pinned request needs its context.
              const editableText =
                (standalone ||
                  (reviewFailure &&
                    !c.active &&
                    s.manifest?.builtin_skills?.length === 1 &&
                    !s.manifest?.skills?.length)) &&
                latest &&
                canPrefill &&
                retryAction &&
                s.execution_available &&
                state.status === "failed" &&
                (failureCode === "execution_failed" ||
                  failureCode === "provider_pre_send_failed") &&
                !s.history_incomplete &&
                !displayInput &&
                visibleText === s.input?.plain_text &&
                !s.input?.quote &&
                !s.input?.draft?.references?.length &&
                !s.input?.media_pins?.length &&
                !s.input?.storyboard_targets?.length
                  ? s.input?.plain_text
                  : undefined;
              return (
                <Fragment key={s.root_run_id}>
                  <MessageScrollerItem
                    messageId={s.root_run_id}
                    scrollAnchor={entry === anchor}
                    className="flex flex-col"
                  >
                    {dateHeading}
                    <ChatPanelUserMessage
                      aria-label="用户消息"
                      text={
                        s.input
                          ? (scriptEpisodes &&
                            visibleText &&
                            !displayInput &&
                            !s.history_incomplete &&
                            !s.input.references_unavailable ? (
                              <EpisodePrompt
                                text={visibleText}
                                script={scriptEpisodes}
                              />
                            ) : (
                              (displayInput?.(visibleText) ?? visibleText)
                            )) ||
                            (s.input.media_pins?.length
                              ? "已添加参考素材"
                              : "未记录输入文字")
                          : s.goal
                      }
                      after={
                        <>
                          {s.input?.references_unavailable &&
                          failureCode !==
                            "conversation_reference_unavailable" ? (
                            <Marker className="mt-2">
                              <MarkerContent>
                                部分参考当前不可访问，原输入仍保留。
                              </MarkerContent>
                            </Marker>
                          ) : null}
                          {s.input?.quote ? (
                            <QuoteReply className="mt-2 line-clamp-3">
                              <ReplyQuote
                                text={s.input.quote.text ?? ""}
                                shot={readQuotedShot(s.input.quote)}
                                round={roundByRun.get(s.input.quote.run_id)}
                              />
                            </QuoteReply>
                          ) : null}
                        </>
                      }
                    >
                      {previousFlow && c.creationFlow ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="mb-1 flex max-w-full"
                          disabled={
                            !c.canStartSubmission ||
                            !!c.creationFlow.issue ||
                            !!c.creationFlow.flow
                          }
                          onClick={() => c.creationFlow?.apply(previousFlow)}
                        >
                          复用流程 · {previousFlow.length} 步
                        </Button>
                      ) : null}
                      {changedNode ? (
                        <Marker className="mb-1">
                          <MarkerContent className="truncate">
                            {changedNode.title}
                          </MarkerContent>
                        </Marker>
                      ) : drama && selected.length ? (
                        <TurnSkills
                          skills={selected}
                          applied={methods}
                          conversation={c}
                          onReuse={reuseSkill}
                        />
                      ) : skillLabels.length > 0 ? (
                        <Badge
                          variant="outline"
                          className="mb-2 max-w-full whitespace-normal"
                        >
                          技能 · {skillLabels.join("、")}
                        </Badge>
                      ) : null}
                      {s.retry_of_run_id ? (
                        <Marker className="mb-2">
                          <MarkerContent>重新生成</MarkerContent>
                        </Marker>
                      ) : null}
                      {(s.input?.media_pins.length ?? 0) > 0 ? (
                        <div className="mb-2 flex flex-wrap gap-2">
                          {s.input!.media_pins.map((pin, index) => (
                            <Attachment
                              orientation="vertical"
                              key={`${pin.bindingId ?? pin.sourceId}/${index}`}
                              className="size-16 shrink-0 overflow-hidden rounded-md"
                            >
                              <AttachmentMedia variant="image">
                                <ProjectMediaPreview
                                  projectID={projectID}
                                  id={pin.sourceId}
                                  kind={pin.mediaKind}
                                />
                              </AttachmentMedia>
                            </Attachment>
                          ))}
                        </div>
                      ) : null}
                    </ChatPanelUserMessage>
                  </MessageScrollerItem>
                  <MessageScrollerItem
                    messageId={`${s.root_run_id}/reply`}
                    aria-label={`${c.hasOlderRuns ? "已加载的" : ""}第${turn}轮回复`}
                    className="mb-3 min-w-0"
                  >
                    <div className="flex min-w-0 flex-col gap-3 text-sm wrap-anywhere">
                      {run.older ? (
                        <Button
                          variant="ghost"
                          onClick={() =>
                            void c.loadOlderMessages(s.root_run_id)
                          }
                        >
                          加载本轮较早消息
                        </Button>
                      ) : null}
                      {drama && methods.length > 0 && (
                        <TurnSkills
                          automatic
                          skills={methods.filter(
                            (method) =>
                              !selected.some(
                                (k) => k.resource_hash === method.resource_hash,
                              ),
                          )}
                          applied={methods}
                          conversation={c}
                          onReuse={reuseSkill}
                        />
                      )}
                      <Sources sources={web} />
                      {isProjectID(episode) && (
                        <div className="flex flex-wrap items-center gap-2">
                          <StudioSceneProgress
                            receipt={studioReceipts(s.events, episode)}
                          />
                          <Button asChild size="sm" variant="outline">
                            <Link
                              onNavigate={
                                onOpenEpisode
                                  ? (event) => {
                                      event.preventDefault();
                                      onOpenEpisode(episode);
                                    }
                                  : undefined
                              }
                              href={`/short-drama/${projectID}?${new URLSearchParams({ tab: "episodes", episode })}`}
                            >
                              返回整集制作
                            </Link>
                          </Button>
                        </div>
                      )}
                      {memoryUpdates.length > 0 && (
                        <div className="flex flex-col gap-1">
                          {memoryUpdates.map((item) => (
                            <PreferenceReceipt
                              key={`${item.action}:${item.preference.id}:${item.preference.updated_at}`}
                              projectID={projectID}
                              update={item}
                              onOpen={onOpenPersonalMemory}
                            />
                          ))}
                        </div>
                      )}
                      <DraftDeliveryLinks
                        owner={c.ownerKey}
                        hasStoryboard={!!boardReply}
                        snapshot={s}
                        writable={writable}
                        projectID={projectID}
                      />
                      {turnRows.map((item) => {
                        if (item.kind === "queue")
                          return (
                            <RunInputQueue
                              key="queue"
                              runID={s.root_run_id}
                              items={item.items}
                            />
                          );
                        if (item.kind === "activity")
                          return (
                            <ConversationActivity
                              key={"activity/" + item.id}
                              operationIDs={
                                item.current
                                  ? (approvedOrder ?? [
                                      ...completedOperationIds,
                                      ...run.messages
                                        .filter((p) => p.kind === "operation")
                                        .map((p) => p.content),
                                    ])
                                  : undefined
                              }
                              parts={item.parts}
                              appliedSkills={
                                item.current
                                  ? [
                                      ...new Set(
                                        methods.map((skill) => skill.name),
                                      ),
                                    ]
                                  : undefined
                              }
                              previous={!item.current}
                              announce={latest}
                              state={state}
                              status={status}
                              taskPlan={taskPlan}
                              streaming={streaming}
                              stopping={latest && c.stopping}
                              waiting={
                                Boolean(questionID) ||
                                unknownApproval ||
                                needsReconciliation
                              }
                              hasAction={actionAvailable}
                              hasReply={hasReply}
                              studio={drama}
                              episode={Boolean(drama && episode)}
                              decisions={item.decisions}
                            />
                          );
                        if (item.kind === "user")
                          return (
                            <ChatPanelUserMessage
                              key={"input/" + item.id}
                              aria-label={
                                item.mode === "steer" ? "调整本轮" : "追问消息"
                              }
                              text={item.text}
                              after={
                                item.state === "unconfirmed" &&
                                writable &&
                                !c.active && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => insertDraft(item.text)}
                                  >
                                    放入草稿
                                  </Button>
                                )
                              }
                            >
                              <Marker>
                                <MarkerContent>
                                  {item.mode === "steer" ? "调整本轮" : "追问"}{" "}
                                  ·{" "}
                                  {item.state === "included"
                                    ? "已纳入"
                                    : item.state === "claimed"
                                      ? "正在采用"
                                      : "未确认纳入"}
                                </MarkerContent>
                              </Marker>
                            </ChatPanelUserMessage>
                          );
                        if (item.kind === "assistant")
                          return (
                            <ConversationReply
                              key={"reply-" + item.id}
                              citations={citations}
                              text={item.text}
                              live={!!streaming}
                              incomplete={
                                interrupted ||
                                completedPayload?.truncated === true
                              }
                            />
                          );
                        const { message, index } = item;
                        const last = index === messages.length - 1;
                        if (
                          last &&
                          shotChanges &&
                          (message.text ===
                            "已准备单镜修改建议，等待你采用。" ||
                            message.text ===
                              `已准备 ${shotChanges.length} 项分镜修改建议，等待你逐项采用。`)
                        )
                          return null;
                        const allowDraft =
                          writable &&
                          canEditDraft &&
                          (latest || drama) &&
                          completed &&
                          c.canStartSubmission &&
                          !s.history_incomplete &&
                          !completedPayload?.truncated;
                        const script =
                          last && screenplay
                            ? readScreenplay(message.text)
                            : undefined;
                        const canPrepareQuote =
                          allowDraft && latest && canPrefill;
                        const canSplit =
                          script &&
                          canPrepareQuote &&
                          c.canvasMentions?.synced &&
                          !c.settings?.skills?.length &&
                          c.skills.some(
                            (skill) =>
                              skill.enabled !== false &&
                              skill.builtin_name === "short-drama-storyboard",
                          );
                        return (
                          <ConversationReply
                            key={"reply-" + message.id}
                            citations={citations}
                            text={message.text}
                            live={false}
                            incomplete={interrupted}
                            nextInput={
                              last &&
                              following &&
                              !following.history_incomplete &&
                              following.session_id === s.session_id
                                ? following.input?.plain_text
                                : undefined
                            }
                            body={
                              last &&
                              boardReply &&
                              repeatsShotTitles(
                                message.text,
                                canvasScene?.storyboard,
                              )
                                ? false
                                : script && (
                                    <ScreenplayReply
                                      script={script}
                                      split={
                                        canSplit
                                          ? (button, id) =>
                                              quoteReply(
                                                button,
                                                s.root_run_id,
                                                message.id,
                                                {
                                                  prompt:
                                                    script.scenes.length > 1 &&
                                                    id
                                                      ? `把引用剧本中的 ${id} 拆成分镜。`
                                                      : "把这场戏拆成分镜。",
                                                  source: message.text,
                                                },
                                              )
                                          : undefined
                                      }
                                    />
                                  )
                            }
                            apply={allowDraft ? insertDraft : undefined}
                            actions={{
                              onAskShot:
                                canSelectShot &&
                                completed &&
                                !s.history_incomplete &&
                                !completedPayload?.truncated &&
                                !interrupted
                                  ? (button, label, selection) =>
                                      quoteReply(
                                        button,
                                        s.root_run_id,
                                        message.id,
                                        {
                                          source: message.text,
                                          prompt: `关于${label}，`,
                                          shot: {
                                            ...selection,
                                            source: message.text,
                                            round:
                                              roundName(turn) ?? "历史回复",
                                          },
                                        },
                                      )
                                  : undefined,
                              onQuote: canEditDraft
                                ? (button) =>
                                    quoteReply(
                                      button,
                                      s.root_run_id,
                                      message.id,
                                    )
                                : undefined,
                              onUseReply: completed ? onUseReply : undefined,
                              onDraftProjectMemory: completed
                                ? onDraftProjectMemory
                                : undefined,
                              useReplyLabel,
                              custom:
                                completed && replyAction
                                  ? (plain) => replyAction(plain, s.input)
                                  : undefined,
                              retry: last && retryAction,
                              truncated:
                                last && completedPayload?.truncated === true,
                              onContinue:
                                writable && latest && !c.active
                                  ? () => insertDraft("从上次中断处继续。")
                                  : undefined,
                              showAttribution:
                                !drama &&
                                !panelAttribution &&
                                last &&
                                terminalStatuses.has(state.status),
                            }}
                          >
                            {last && boardReply}
                          </ConversationReply>
                        );
                      })}
                      {onOpenSource && sources.length > 0 && (
                        <ProjectEvidenceLinks
                          sources={sources}
                          onOpen={onOpenSource}
                        />
                      )}
                      {(continuation || gaps.length > 0) && (
                        <ReviewNext
                          conversation={c}
                          selected={selected}
                          manifest={s.manifest}
                          gaps={gaps}
                          continuation={continuation}
                          insert={insertDraft}
                        />
                      )}
                      {shotChanges && (
                        <ShotFieldProposal
                          snapshot={s}
                          projectID={projectID}
                          writable={writable}
                          locate={
                            changedCanvas &&
                            changedCanvas === c.canvasMentions?.canvasID &&
                            onOpenCanvasScene
                              ? (id) =>
                                  onOpenCanvasScene({
                                    canvasId: changedCanvas,
                                    focusNodeId: id,
                                    focusRequest: crypto.randomUUID(),
                                    createdNodeIds: [],
                                    createdCount: 0,
                                  })
                              : undefined
                          }
                        />
                      )}
                      <ConversationResults
                        projectID={projectID}
                        messages={run.messages}
                        operationIDs={completedOperationIds}
                        orderedBatch={!!approvedOrder}
                        afterOrder={
                          attachRoles
                            ? (id, i) => (
                                <TurnaroundCandidate
                                  key={id}
                                  owner={c.ownerKey}
                                  params={{
                                    pid: projectID,
                                    sid: s.session_id,
                                    rid: s.root_run_id,
                                    entry_id: targets[i]!.entry_id,
                                  }}
                                  ordinal={i + 1}
                                  target={targets[i]!}
                                  expectedOrder={id}
                                  shownOrders={approvedOrder}
                                  writable={writable}
                                />
                              )
                            : undefined
                        }
                        onAdopt={onAdoptResult}
                        onAdoptText={onAdoptText}
                        onReference={onReference}
                        onReuse={
                          canEditDraft && writable ? onReuseDraft : undefined
                        }
                      />
                      {!attachRoles &&
                        s.manifest?.character_turnaround &&
                        [
                          "completed",
                          "needs_reconciliation",
                          "waiting_delivery",
                        ].includes(state.status) && (
                          <TurnaroundResults
                            key={s.root_run_id}
                            params={{
                              pid: projectID,
                              sid: s.session_id,
                              rid: s.root_run_id,
                            }}
                            owner={c.ownerKey}
                            manifest={s.manifest.character_turnaround}
                            shownOrders={completedOperationIds}
                            writable={writable}
                          />
                        )}
                      <ConversationProduction
                        facts={state.production}
                        writable={writable}
                        projectID={projectID}
                        rootRunID={s.root_run_id}
                        onRefresh={c.refresh}
                      />
                      {s.recovery?.some((item) => item.parked_at) && (
                        <Marker role="status">
                          <MarkerContent>
                            执行恢复已暂停，请核对原任务记录后再继续。
                          </MarkerContent>
                        </Marker>
                      )}
                      {!messages.length && boardReply}
                      {canvasScene?.ui &&
                      c.canvasMentions?.canvasID === canvasScene.canvasId ? (
                        <SceneControls
                          scene={canvasScene}
                          canvas={c.canvasMentions}
                          historical={!latest}
                          submittedNodeID={
                            readCanvasAdmission(projectID, c.session, s)?.nodeID
                          }
                          focus={onOpenCanvasScene}
                          resume={
                            writable &&
                            c.canStartSubmission &&
                            c.phase === "idle" &&
                            !c.draft.references.length &&
                            !c.draft.document.content.some(
                              (p) => p.content?.length,
                            )
                              ? (node) => {
                                  c.changeDraft(
                                    continueSceneDraft(
                                      c.draft,
                                      canvasScene.canvasId,
                                      node,
                                    ),
                                  );
                                  onFocusComposer?.();
                                }
                              : undefined
                          }
                        />
                      ) : (
                        canvasScene &&
                        !canvasScene.storyboard &&
                        canvasScene.createdCount > 0 && (
                          <Card size="sm">
                            <CardContent className="flex flex-wrap items-center justify-between gap-2">
                              <span
                                role="status"
                                className="flex items-center gap-2"
                              >
                                <LayoutGrid aria-hidden />
                                已同步到画布
                              </span>
                              {onOpenCanvasScene && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => onOpenCanvasScene(canvasScene)}
                                >
                                  在画布中查看
                                </Button>
                              )}
                            </CardContent>
                          </Card>
                        )
                      )}
                      {actionAvailable && (
                        <div
                          ref={latest ? actionRef : undefined}
                          tabIndex={-1}
                          className="min-w-0 scroll-my-4"
                        >
                          {questionID ? (
                            <RunInteractionCard
                              key={`${projectID}/${s.session_id}/${s.root_run_id}/${questionID}`}
                              projectID={projectID}
                              sessionID={s.session_id}
                              runID={s.root_run_id}
                              interactionID={questionID}
                              flow={previousFlow}
                              disabled={
                                !writable ||
                                c.stopping ||
                                !s.execution_available
                              }
                              reload={c.loadRun}
                            />
                          ) : null}
                          {state.status === "waiting_approval" &&
                          state.proposal ? (
                            <CreationApproval
                              key={`${projectID}/${state.proposal.proposal_id}/${state.proposal.candidate_hash}`}
                              proposal={state.proposal}
                              canvasID={
                                writable &&
                                latest &&
                                c.session?.id === s.session_id &&
                                c.session.project_id === projectID
                                  ? c.session.canvas_id
                                  : undefined
                              }
                              projectID={projectID}
                              disabled={
                                !writable ||
                                !latest ||
                                c.stopping ||
                                (c.control?.current_decision?.root_run_id ===
                                  s.root_run_id &&
                                  c.control?.delivery_status === "pending")
                              }
                              command={c.command}
                            />
                          ) : null}
                        </div>
                      )}
                      {state.status === "paused" && latest ? (
                        <Button
                          variant="outline"
                          disabled={
                            !writable || c.stopping || !s.execution_available
                          }
                          onClick={() => void c.command("resume")}
                        >
                          继续创作
                        </Button>
                      ) : null}
                      {unknownApproval ? (
                        <div className="space-y-2">
                          <Button
                            variant="outline"
                            size="sm"
                            aria-description="生成任务可能已提交，可刷新原任务或在任务列表中查看。"
                            onClick={() => void c.loadRun(s.root_run_id)}
                          >
                            刷新原任务
                          </Button>
                        </div>
                      ) : latest && needsReconciliation ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="self-start pointer-coarse:min-h-11"
                          disabled={
                            !writable ||
                            c.stopping ||
                            !s.execution_available ||
                            c.phase !== "idle"
                          }
                          onClick={() => void c.command("pause")}
                        >
                          {drama ? "暂停并核对任务" : "暂停以核对原任务"}
                        </Button>
                      ) : null}
                      {noOutput && (
                        <Marker role={latest ? "status" : undefined}>
                          <MarkerContent>本轮没有可展示的回复</MarkerContent>
                        </Marker>
                      )}
                      {!messages.length && retryAction && (
                        <footer className="flex flex-wrap gap-1">
                          {retryAction}
                          {editableText?.trim() && reviewFailure ? (
                            <ReviewNext
                              conversation={c}
                              selected={selected}
                              manifest={s.manifest}
                              gaps={[]}
                              restore={editableText}
                              insert={insertDraft}
                            />
                          ) : (
                            editableText?.trim() && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="pointer-coarse:min-h-11"
                                onClick={() => insertDraft(editableText)}
                              >
                                编辑原文
                              </Button>
                            )
                          )}
                        </footer>
                      )}
                      {s.history_incomplete ? (
                        <Marker>
                          <MarkerContent>
                            此旧记录可能缺少早期消息，当前仅显示保留的公开内容。
                          </MarkerContent>
                        </Marker>
                      ) : null}
                      {!s.execution_available ? (
                        <Marker>
                          <MarkerContent>
                            此记录使用的执行版本已不可用，可以查看历史。
                          </MarkerContent>
                        </Marker>
                      ) : null}
                    </div>
                  </MessageScrollerItem>
                </Fragment>
              );
            })}
            {outgoing ? (
              <>
                <MessageScrollerItem
                  messageId="pending-submission"
                  scrollAnchor={!panelTask?.open}
                  className="flex flex-col"
                >
                  {standalone && !rows.length && (
                    <Marker role="heading" aria-level={3} className="mb-5">
                      <MarkerContent>
                        {dayLabel(new Date(outgoing.sentAt), new Date())}
                      </MarkerContent>
                    </Marker>
                  )}
                  <ChatPanelUserMessage
                    aria-label="用户消息"
                    pending
                    text={displayInput?.(outgoing.text) ?? outgoing.text}
                  />
                </MessageScrollerItem>
                <MessageScrollerItem messageId="pending-reply">
                  <ConversationPending
                    label={c.phase === "submitting" ? "正在发送" : "已受理"}
                  />
                </MessageScrollerItem>
              </>
            ) : (
              c.phase === "submitting" && (
                <MessageScrollerItem
                  messageId="pending-submission"
                  scrollAnchor={!panelTask?.open}
                >
                  <ConversationPending label="正在发送" />
                </MessageScrollerItem>
              )
            )}
            {panelTask && <PanelTaskMessage {...panelTask} />}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton className="pointer-coarse:size-11" />
      </MessageScroller>
    </MessageScrollerProvider>
  );
  return (
    <StudioDraftText value={canEditDraft && c.draft ? draftText(c.draft) : ""}>
      {thread}
    </StudioDraftText>
  );
}

type DeliveredCard = {
  node_id: string;
  title: string;
  kind?: string;
  shot_id?: string;
};

function ProjectEvidenceLinks({
  sources,
  onOpen,
}: {
  sources: ProjectSource[];
  onOpen: (source: ProjectSource) => void;
}) {
  const links = (
    <div
      role="group"
      aria-label="本轮查阅的原文"
      className="flex min-w-0 flex-wrap gap-1"
    >
      {sources.map((source) => (
        <Button
          key={source.key}
          size="sm"
          variant="outline"
          className="max-w-full min-w-0"
          onClick={() => onOpen(source)}
        >
          <span className="truncate">
            {source.key} · {sourceLabel(source)}
          </span>
        </Button>
      ))}
    </div>
  );
  if (sources.length <= 2) return links;
  return (
    <Collapsible className="grid min-w-0 gap-1">
      <CollapsibleTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="group justify-self-start text-muted-foreground"
        >
          <BookOpen data-icon="inline-start" />
          本轮原文 · {sources.length} 条
          <ChevronDown
            data-icon="inline-end"
            className="group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{links}</CollapsibleContent>
    </Collapsible>
  );
}

function DraftDeliveryLinks({
  owner,
  snapshot,
  writable,
  projectID,
  hasStoryboard,
}: {
  hasStoryboard: boolean;
  owner: string;
  snapshot: API.RunSnapshot;
  writable: boolean;
  projectID: string;
}) {
  const payload = snapshot.events?.findLast(
    (event) => event.event_type === "run.completed",
  )?.payload;
  if (
    payload?.script_assets !== undefined ||
    snapshot.manifest?.asset_delivery === "library"
  ) {
    const receipt = stagedDelivery(snapshot);
    if (!receipt || !isProjectID(projectID)) return null;
    return (
      <Collapsible className="grid min-w-0 gap-1">
        <CollapsibleTrigger asChild>
          <Button size="sm" variant="outline" className="justify-self-start">
            查看 {receipt.cards.length} 项候选
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="grid gap-1" aria-label="本集资产候选">
            {receipt.cards.map(({ node, title, kind }) => (
              <li
                key={node}
                className="flex min-w-0 items-center justify-between gap-1"
              >
                <Typeset as="span" className="min-w-0 wrap-anywhere">
                  {title}
                </Typeset>
                {writable && (
                  <AssetDraftAction
                    owner={owner}
                    params={{
                      pid: projectID,
                      sid: snapshot.session_id,
                      rid: snapshot.root_run_id,
                      node,
                    }}
                    canvasID={receipt.canvas}
                    kind={kind}
                    title={title}
                    fromBook
                  />
                )}
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    );
  }
  const delivery = payload?.canvas_draft;
  if (
    !delivery ||
    !["written", "reused"].includes(delivery.status) ||
    !isProjectID(delivery.canvas_id) ||
    !Array.isArray(delivery.nodes)
  )
    return null;
  const nodes: DeliveredCard[] = delivery.nodes.filter(
    (node: unknown): node is DeliveredCard =>
      !!node &&
      typeof node === "object" &&
      "node_id" in node &&
      isProjectID(node.node_id) &&
      "title" in node &&
      typeof node.title === "string",
  );
  const source = delivery.source;
  const sourceHref =
    isProjectID(projectID) &&
    source &&
    isProjectID(source.version_id) &&
    isProjectID(source.lineage_id) &&
    isProjectID(source.source_id) &&
    Number.isSafeInteger(source.start) &&
    Number.isSafeInteger(source.end) &&
    source.start >= 0 &&
    source.end > source.start &&
    source.end - source.start <= 8000
      ? source.version_span
        ? `/short-drama/${projectID}?tab=script`
        : `/short-drama/${projectID}?${new URLSearchParams({ tab: "script", version: source.version_id, lineage: source.lineage_id, source: source.source_id, start: String(source.start), end: String(source.end) })}`
      : undefined;
  if (!nodes.length) return null;
  if (hasStoryboard && !sourceHref && !isProjectID(delivery.brief_id))
    return null;
  return (
    <nav aria-label="本轮画布草稿" className="flex flex-wrap gap-2">
      {sourceHref && (
        <Button asChild size="sm" variant="ghost">
          <Link href={sourceHref}>
            {source?.version_span ? "查看项目剧本" : "查看原剧本选段"}
          </Link>
        </Button>
      )}
      {!hasStoryboard &&
        nodes.map((node) => (
          <span key={node.node_id} className="inline-flex items-center gap-1">
            <Button asChild size="sm" variant="outline">
              <Link
                href={`/canvas?${new URLSearchParams({ canvas_id: delivery.canvas_id, node_id: node.node_id })}`}
              >
                {node.title}
              </Link>
            </Button>
            {writable &&
              isProjectID(projectID) &&
              (node.kind === "character" ||
                node.kind === "scene" ||
                node.kind === "prop") && (
                <AssetDraftAction
                  owner={owner}
                  key={snapshot.root_run_id + "-" + node.node_id}
                  params={{
                    pid: projectID,
                    sid: snapshot.session_id,
                    rid: snapshot.root_run_id,
                    node: node.node_id,
                  }}
                  canvasID={delivery.canvas_id}
                  title={node.title}
                  kind={node.kind === "scene" ? "location" : node.kind}
                />
              )}
            {writable &&
              node.kind === "shot" &&
              (node.shot_id === undefined || isProjectID(node.shot_id)) && (
                <ShotDraftActions
                  projectID={projectID}
                  sessionID={snapshot.session_id}
                  runID={snapshot.root_run_id}
                  canvasID={delivery.canvas_id}
                  nodeID={node.node_id}
                  shotID={node.shot_id}
                  title={node.title}
                />
              )}
          </span>
        ))}
      {writable &&
        (sourceHref || isProjectID(delivery.brief_id)) &&
        nodes.length === 3 &&
        nodes.every((node) => node.kind === "shot") && (
          <SceneTimelineAction
            key={snapshot.root_run_id}
            projectID={projectID}
            sessionID={snapshot.session_id}
            runID={snapshot.root_run_id}
            canvasID={delivery.canvas_id}
            nodes={nodes}
          />
        )}
    </nav>
  );
}

type ApprovalItem = NonNullable<
  ReturnType<typeof readOperationBatch>
>["items"][number];

function batchCreditSummary(reserved: number, authorized: number) {
  const hold = `预占 ${formatCreditMicros(reserved)}`;
  return authorized > reserved
    ? `${hold}，最多扣 ${formatCreditMicros(authorized)}`
    : hold;
}

function BatchReferenceQuote({
  projectID,
  item,
  report,
}: {
  projectID: string;
  item: ApprovalItem;
  report: (id: string, ready: boolean) => void;
}) {
  const { id, quote, mode } = item;
  const update = useCallback(
    (ready: boolean) => report(id, ready),
    [id, report],
  );
  return (
    <TaskDetail
      id={id}
      projectID={projectID}
      presentation="quote"
      expectedMode={mode}
      expectedQuoteMicros={quote}
      expectedAuthorizedMicros={item.authorized}
      onAvailabilityChange={update}
    />
  );
}

function useBatchAvailability(batch: ReturnType<typeof readOperationBatch>) {
  // The card is keyed by proposal + candidate hash. A new offer starts with
  // no verified sub-orders and an independent deadline.
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const report = useCallback(
    (id: string, ready: boolean) =>
      setChecked((prev) => {
        if (prev.has(id) === ready) return prev;
        const next = new Set(prev);
        if (ready) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const expires = batch?.expires;
  const [expired, setExpired] = useState(
    () => expires !== undefined && expires <= Date.now(),
  );
  useEffect(() => {
    if (expires === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const recheck = () => {
      const remaining = expires - Date.now();
      if (remaining <= 0) setExpired(true);
      else timer = setTimeout(recheck, Math.min(remaining, 2147483647));
    };
    timer = setTimeout(
      recheck,
      Math.min(Math.max(0, expires - Date.now()), 2147483647),
    );
    return () => clearTimeout(timer);
  }, [expires]);
  const ready =
    !expired &&
    batch?.items.every(
      (item) => !requiresReferenceQuote(item.mode) || checked.has(item.id),
    );
  return { ready, report, expired };
}

function CreationApproval({
  proposal,
  projectID,
  canvasID,
  disabled,
  command,
}: {
  proposal: API.ProposalView;
  projectID: string;
  canvasID?: string;
  disabled: boolean;
  command: ConversationController["command"];
}) {
  const [quoteReady, setQuoteReady] = useState(false);
  const [submitting, submit] = useTransition();
  const locked = disabled || submitting;
  const delivery = readShotDeliveryProposal(proposal.candidate);
  const batch = readOperationBatch(proposal);
  const availability = useBatchAvailability(batch);
  const proposedOperation = proposal.candidate.operation_id;
  const proposedCost = proposal.candidate.quote_detail;
  const isBatch = proposal.candidate.kind === operationBatchCandidateKind;
  const unreadableDelivery =
    proposal.candidate.kind === shotDeliveryCandidateKind && !delivery;

  const needsQuote =
    !isBatch && !delivery && Object.hasOwn(proposal.candidate, "operation_id");
  const authorized = proposal.budget_micros ?? proposal.quote_micros;
  const single =
    needsQuote &&
    isProjectID(proposedOperation) &&
    (proposal.candidate.authorized_micros ?? proposal.quote_micros) ===
      authorized &&
    creditAuthorization(proposedCost, proposal.quote_micros, authorized) !==
      null;
  const review = useCanvasQuoteReview(
    projectID,
    single ? canvasID : undefined,
    proposal,
  );
  return review.display(
    <ApprovalCard
      className="max-w-none min-w-0"
      state="request"
      aria-busy={submitting}
      icon={<ClipboardCheck className="size-4" />}
      title={isBatch ? "请确认生成清单" : "请确认创作方案"}
      allowOnceLabel={
        batch
          ? `确认全部 ${batch.items.length} 项`
          : isProjectID(proposedOperation)
            ? "确认生成"
            : "批准方案"
      }
      allowOnceDisabled={
        locked ||
        !!review.notice ||
        (needsQuote && (!single || !quoteReady)) ||
        unreadableDelivery ||
        (isBatch && (!batch || !availability.ready))
      }
      onAllowOnce={() => submit(() => command("approve"))}
      denyLabel="驳回方案"
      denyDisabled={locked}
      onDeny={() => submit(() => command("reject"))}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <GenerationReminder reasons={proposal.candidate.reminder_reasons} />
        {review.notice && (
          <Alert role="status">
            <AlertDescription>{review.notice}</AlertDescription>
          </Alert>
        )}
        {batch && availability.expired && (
          <Alert role="alert">
            <AlertDescription>
              清单中有报价已失效，请驳回后重新获取。
            </AlertDescription>
          </Alert>
        )}
        {needsQuote && !single && (
          <Alert role="alert">
            <AlertDescription>暂时无法读取生成内容</AlertDescription>
          </Alert>
        )}
        {single && (
          <TaskDetail
            id={proposedOperation}
            projectID={projectID}
            presentation="quote"
            expectedQuoteMicros={proposal.quote_micros}
            expectedAuthorizedMicros={authorized}
            onAvailabilityChange={setQuoteReady}
          />
        )}
        {batch ? (
          <ol aria-label="待确认的生成任务" className="divide-y">
            {batch.items.map((item) => {
              const label = creationModeLabel(item.mode);
              return (
                <li key={item.id} className="flex flex-col gap-1 py-2 text-sm">
                  {(item.shotTitle || item.characterTitle) && (
                    <CardTitle className="wrap-anywhere">
                      {item.shotTitle ?? item.characterTitle}
                    </CardTitle>
                  )}
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <Typeset
                      as="span"
                      className="min-w-0 font-medium wrap-anywhere"
                    >
                      {typeof label === "string" ? label : item.mode} ·{" "}
                      {item.model}
                    </Typeset>
                    <span className="text-right tabular-nums">
                      {batch.credits
                        ? batchCreditSummary(item.quote, item.authorized)
                        : money(item.quote)}
                    </span>
                  </div>
                  {requiresReferenceQuote(item.mode) ? (
                    <BatchReferenceQuote
                      item={item}
                      projectID={projectID}
                      report={availability.report}
                    />
                  ) : (
                    <>
                      <CardContent className="p-0 wrap-anywhere whitespace-pre-wrap">
                        {item.prompt}
                      </CardContent>
                      {item.parameters && (
                        <CardDescription className="wrap-anywhere">
                          {item.parameters}
                        </CardDescription>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        ) : isBatch ? (
          <Alert role="alert">
            <AlertDescription>
              生成清单或报价不完整，请驳回后重新生成。
            </AlertDescription>
          </Alert>
        ) : delivery ? (
          <>
            <div className="aspect-video max-w-md overflow-hidden rounded-lg">
              <ProjectMediaPreview
                projectID={projectID}
                id={delivery.assetID}
                kind="video"
                large
                interactive
              />
            </div>
            <CardDescription>
              裁剪起点 {delivery.sourceStartMS / 1000} 秒 · 时长{" "}
              {delivery.durationMS / 1000} 秒
            </CardDescription>
            <CardDescription>
              {delivery.aspectRatio} · {delivery.fps} fps · {delivery.format}{" "}
              工程
            </CardDescription>
          </>
        ) : unreadableDelivery ? (
          <Alert role="alert">
            <AlertDescription>
              制作方案暂时无法读取，请重新生成方案。
            </AlertDescription>
          </Alert>
        ) : null}
        {batch ? (
          <CardTitle className="tabular-nums">
            {batch.credits
              ? `合计${batchCreditSummary(batch.total, batch.authorized)}`
              : `预计预留合计 ${money(batch.total)}`}
          </CardTitle>
        ) : (
          !isBatch &&
          (isProjectID(proposedOperation) &&
          proposedCost &&
          typeof proposedCost === "object" &&
          !Array.isArray(proposedCost) ? (
            <div className="text-sm text-muted-foreground">
              <QuoteCostDetail
                amount={proposal.quote_micros}
                detail={proposedCost}
                summaryOnly
              />
            </div>
          ) : (
            <Marker>
              <MarkerContent>
                {delivery
                  ? "采用与导出不新增生成费用"
                  : typeof proposal.quote_micros === "number"
                    ? `预计费用 ${money(proposal.quote_micros)}`
                    : "费用以正式报价为准"}
              </MarkerContent>
            </Marker>
          ))
        )}
      </div>
    </ApprovalCard>,
  );
}

function GenerationReminder({ reasons }: { reasons: unknown }) {
  if (!Array.isArray(reasons)) return null;
  const labels: Record<string, string> = {
    reference_video: "此方案使用参考视频",
    model_change: "此方案更改了模型或分辨率",
    credit_threshold: "预计积分达到提醒阈值",
  };
  const messages = reasons.flatMap((reason: unknown) =>
    typeof reason === "string" && Object.hasOwn(labels, reason)
      ? [labels[reason]]
      : [],
  );
  if (!messages.length) return null;
  return (
    <Alert>
      <AlertDescription>{messages.join("。")}</AlertDescription>
    </Alert>
  );
}
