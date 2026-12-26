"use client";
import { conversationTimeline } from "./conversation-timeline";
import {
  noFilter,
  filterLabel,
  type ConversationFilter,
} from "./conversation-filter";
import type { DirectReuse } from "./conversation-direct-composer";
import { readCanvasAdmission, useCanvasQuoteReview } from "./canvas-approval";
import { StudioReply } from "./studio-reply";
import { readableReply } from "./studio-ui";
import { WebSources } from "./web-sources";
import { piTranscript, toolSummary } from "./conversation-live";
import { appendConversationDraft } from "./run-input-composer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import Link from "next/link";
import { isProjectID } from "@/components/projects/project";
import { RunInteractionCard, interactionNotice } from "./run-interaction-card";
import { SceneTimelineAction } from "./scene-timeline-action";
import { TurnaroundCandidate, TurnaroundResults } from "./turnaround-candidate";
import { AssetDraftAction } from "./asset-draft-action";
import { ShotDraftActions } from "./shot-video-action";
import { ShotFieldProposal } from "./shot-field-proposal";
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { SceneControls, continueSceneDraft } from "./scene-controls";
import { Ellipsis, Copy, LayoutGrid, Quote, RefreshCw } from "lucide-react";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ChatPanelUserMessage } from "@/components/ui/assistant-ui/elements/chat-panel";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import { GenerationLoader } from "@/components/ui/assistant-ui/elements/loading-state";
import { ConversationActivity, runStatusLabels } from "./conversation-activity";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { Attachment, AttachmentMedia } from "@/components/ui/attachment";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { MarkdownContent } from "@/components/canvas-editor/runtime/components/editor/markdown-content.tsx";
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
  evidenceHidden,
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
  runBuiltinSkillLabels,
  shotDeliveryCandidateKind,
  type ConversationCanvasSceneSync,
} from "./conversation-state";
import { inputIssue } from "./input-issue";
import { PreferenceReceipt } from "./preference-receipt";
import { ConversationProduction } from "./conversation-production";
import { ConversationResults } from "./conversation-result";
import { projectSource, type ProjectSource } from "./project-citation";
import { readFlowNodes } from "./creation-flow";

const evidenceChangedMessage =
  "之前使用的项目证据已变更或不可访问。请新建会话并选择当前来源。";

export function ConversationThread({
  conversation: c,
  drama = false,
  standalone = false,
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
  approvalRef,
  onQuoteSelected,
  onOpenSource,
  replyAction,
  displayInput,
  onDraftProjectMemory,
  onOpenPersonalMemory,
  useReplyLabel = "作为剧本草稿",
}: {
  conversation: ConversationController;
  drama?: boolean;
  standalone?: boolean;
  canEditDraft?: boolean;
  onReuseDraft?: (draft: ConversationController["draft"]) => void;
  filter?: ConversationFilter;
  onClearFilter?: () => void;
  onDirectSettled?: (id: string) => void;
  onEditOperation?: (request: DirectReuse) => void;
  projectID: string;
  writable?: boolean;
  onUseReply?: (text: string) => void;
  approvalRef?: React.Ref<HTMLDivElement>;
  onQuoteSelected?: () => void;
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
  const [notice, setNotice] = useState("");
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
  const search = filterLabel(filter);
  const [reading, setReading] = useState(false);
  async function readEarlier() {
    if (reading) return;
    setReading(true);
    try {
      if (earlier.length) await c.loadOlderMessages(earlier[0]);
      else await c.loadOlderRuns();
    } finally {
      setReading(false);
    }
  }
  const pendingQuote = useRef<{
    trigger: HTMLButtonElement;
    run: string;
    message: string;
  } | null>(null);
  function insertDraft(text: string) {
    appendConversationDraft(c, text);
    onQuoteSelected?.();
  }
  function quoteReply(
    trigger: HTMLButtonElement,
    run: string,
    message: string,
  ) {
    pendingQuote.current = { trigger, run, message };
    void c.quoteMessage(run, message);
  }
  const focusQuote = useEffectEvent(() => onQuoteSelected?.());
  useEffect(() => {
    const pending = pendingQuote.current;
    if (!pending || !c.quote) return;
    if (
      pending.run !== c.quote.ref.run_id ||
      pending.message !== c.quote.ref.message_id
    )
      return;
    pendingQuote.current = null;
    if (document.activeElement === pending.trigger) focusQuote();
  }, [c.quote]);
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      {search && (
        <div className="mx-auto flex w-full max-w-[var(--conversation-column,100%)] flex-wrap items-center gap-2 py-1 text-xs text-muted-foreground">
          <span className="max-w-44 truncate" title={search}>
            {search}
          </span>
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
          {protectedItems && <span>保留处理中和待确认的任务</span>}
          {!!(c.hasOlderRuns || earlier.length) && (
            <Button
              size="sm"
              variant="ghost"
              disabled={reading}
              onClick={() => void readEarlier()}
            >
              {reading ? "正在读取…" : "搜索更早内容"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClearFilter}>
            清除筛选
          </Button>
        </div>
      )}
      <MessageScroller className="flex-1">
        <MessageScrollerViewport aria-label="对话消息" preserveScrollOnPrepend>
          <MessageScrollerContent
            className={
              drama
                ? "mx-auto w-full gap-6 px-5 pt-4 pb-6"
                : standalone
                  ? "mx-auto w-full max-w-[var(--conversation-column,100%)] gap-6 py-6 sm:gap-10"
                  : "mx-auto w-full max-w-[var(--conversation-column,100%)] gap-6 pt-4 pb-8 sm:gap-8"
            }
          >
            {c.hasOlderRuns && !search ? (
              <MessageScrollerItem messageId="load-older">
                <Button variant="ghost" onClick={() => void c.loadOlderRuns()}>
                  加载更早对话
                </Button>
              </MessageScrollerItem>
            ) : null}
            {rows.map(({ entry, visible, heading, turn }) => {
              const dateHeading =
                standalone && heading ? (
                  <h3 className="mb-6 text-xl leading-8 font-normal sm:text-2xl">
                    {heading}
                  </h3>
                ) : null;
              if (entry.kind !== "agent") {
                const type = entry.kind;
                return (
                  <MessageScrollerItem
                    key={"media/" + entry.id}
                    messageId={"media/" + entry.id}
                    scrollAnchor={visible}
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
                      <GenerationLoader
                        role="status"
                        label="正在读取对话…"
                        tick={summary.accepted_revision}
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
                    <p role="status" className="text-sm text-muted-foreground">
                      {evidenceChangedMessage}
                    </p>
                  </MessageScrollerItem>
                );
              const recorded: unknown = s.events?.findLast(
                (e) => e.event_type === "run.completed",
              )?.payload.project_evidence;
              const sources =
                Array.isArray(recorded) && !s.history_incomplete
                  ? recorded.flatMap((value: unknown) => {
                      const source = projectSource(value);
                      return source?.key ? [source] : [];
                    })
                  : [];
              const sceneProgress = s.events?.findLast(
                (e) => e.event_type === "episode.scene.completed",
              )?.payload;
              const episode =
                s.events?.findLast((e) => e.event_type === "run.completed")
                  ?.payload.episode_storyboard?.episode_id ??
                sceneProgress?.episode_id ??
                s.manifest?.script_episode?.episode_id;
              const failedEvent =
                state.status === "failed"
                  ? s.events?.findLast((e) => e.event_type === "run.failed")
                      ?.payload
                  : undefined;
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
              const episodeFailure =
                state.status === "failed" && isProjectID(episode)
                  ? s.events?.findLast((e) => e.event_type === "run.failed")
                      ?.payload
                  : undefined;
              const previousFlow = readFlowNodes(s.manifest?.creation_flow);
              const skillLabels =
                typeof domain?.title === "string"
                  ? [domain.title]
                  : runBuiltinSkillLabels(s.manifest, c.skills);
              const interaction = s.events?.findLast(
                (event) =>
                  event.event_type === "interaction.requested" ||
                  event.event_type === "interaction.resolved",
              );
              const questionID =
                latest &&
                state.status === "running" &&
                interaction?.event_type === "interaction.requested" &&
                typeof interaction.payload.interaction_id === "string"
                  ? interaction.payload.interaction_id
                  : null;
              const unknownApproval = isApprovalOutcomeUnknown(state);
              const needsReconciliation =
                state.status === "needs_reconciliation" ||
                (state.status === "failed" &&
                  c.unresolved.includes(s.root_run_id));
              const stopped =
                state.status === "cancelled" &&
                s.events?.findLast(
                  (event) => event.event_type === "run.cancelled",
                )?.payload.action === "stop";
              const status =
                unknownApproval || needsReconciliation
                  ? "原任务提交结果待核对"
                  : latest && c.stopping
                    ? "正在停止，等待执行回执"
                    : questionID
                      ? "等待回复"
                      : stopped
                        ? "已停止"
                        : (runStatusLabels[state.status] ?? "正在同步状态");
              const messages = [
                ...new Map(
                  run.messages
                    .filter((p) => p.kind === "assistant")
                    .map((p) => [p.message_id, p.message_id]),
                ).keys(),
              ].map((id) => ({
                id,
                text: run.messages
                  .filter((p) => p.message_id === id && p.kind === "assistant")
                  .sort((a, b) => a.part_index - b.part_index)
                  .map((p) => p.content)
                  .join(""),
              }));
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
              const streaming = !terminalStatuses.has(state.status)
                ? run.streaming
                : undefined;
              const transcript = piTranscript(
                s,
                messages.length ? undefined : streaming,
              );
              // Keep later tool batches next to the follow-up that caused them.
              const firstTools =
                standalone && transcript[0]?.kind === "tools"
                  ? transcript[0]
                  : undefined;
              const failedTools =
                standalone && status === runStatusLabels.completed
                  ? transcript.reduce(
                      (count, item) =>
                        count + (item.kind === "tools" ? item.failed : 0),
                      0,
                    )
                  : 0;
              const retryAction =
                !needsReconciliation &&
                issue?.retry !== false &&
                canRegenerateConversationRun(s) &&
                s.input &&
                !s.input.references_unavailable &&
                state.failure?.code !== "conversation_reference_unavailable" &&
                state.failure?.code !== "project_memory_changed" &&
                state.failure?.code !== "project_evidence_changed" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="pointer-coarse:min-h-11"
                    disabled={
                      !writable ||
                      !c.canStartSubmission ||
                      !s.execution_available
                    }
                    onClick={() => void c.retry(s.root_run_id)}
                  >
                    <RefreshCw data-icon="inline-start" />
                    重新生成
                  </Button>
                ) : null;
              return (
                <Fragment key={s.root_run_id}>
                  <MessageScrollerItem
                    messageId={s.root_run_id}
                    scrollAnchor
                    className="flex flex-col"
                  >
                    {dateHeading}
                    <ChatPanelUserMessage
                      aria-label="用户消息"
                      className="max-w-[90%] wrap-anywhere"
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
                      {skillLabels.length > 0 ? (
                        <p className="mb-2 inline-flex items-center rounded-md bg-background/60 px-2 py-0.5 text-xs text-muted-foreground">
                          技能 · {skillLabels.join("、")}
                        </p>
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
                      <p className="break-words whitespace-pre-wrap">
                        {s.input
                          ? (displayInput?.(s.input.plain_text) ??
                              s.input.plain_text) ||
                            (s.input.media_pins?.length
                              ? "已添加参考素材"
                              : "未记录输入文字")
                          : s.goal}
                      </p>
                      {s.input?.references_unavailable ? (
                        <p className="mt-2 text-xs text-muted-foreground">
                          部分参考当前不可访问，原输入仍保留。
                        </p>
                      ) : null}
                      {s.input?.quote ? (
                        <blockquote className="mt-2 line-clamp-3 border-l-2 pl-2 text-xs text-muted-foreground">
                          <MarkdownContent
                            value={
                              drama
                                ? readableReply(s.input.quote.text ?? "")
                                : (s.input.quote.text ?? "")
                            }
                            plainText
                          />
                        </blockquote>
                      ) : null}
                    </ChatPanelUserMessage>
                  </MessageScrollerItem>
                  <MessageScrollerItem
                    messageId={`${s.root_run_id}/reply`}
                    aria-label={`${c.hasOlderRuns ? "已加载的" : ""}第${turn}轮回复`}
                  >
                    <div
                      className={`flex min-w-0 flex-col text-sm wrap-break-word ${drama ? "gap-2" : "gap-3"}`}
                    >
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
                      <ConversationActivity
                        standalone={standalone}
                        completedTools={
                          firstTools ? toolSummary(firstTools) : undefined
                        }
                        announce={latest}
                        state={state}
                        status={
                          failedTools
                            ? `回复完成 · ${failedTools} 次工具调用失败`
                            : status
                        }
                        taskPlan={questionID ? undefined : taskPlan}
                        streaming={questionID ? undefined : streaming}
                        stopping={latest && c.stopping}
                        waiting={
                          Boolean(questionID) ||
                          unknownApproval ||
                          needsReconciliation
                        }
                        hasReply={Boolean(
                          messages.length || streaming?.messages.length,
                        )}
                        episode={Boolean(drama && episode)}
                        tick={s.events?.length ?? 0}
                      />
                      {!evidenceFailure && <WebSources events={s.events} />}
                      {drama &&
                        state.status === "failed" &&
                        !messages.length &&
                        !episode &&
                        !evidenceFailure &&
                        !issue && (
                          <p className="text-sm leading-6">
                            {c.unresolved.length
                              ? "这次请求还没有收到完整回执。请先查看状态，避免重复提交。"
                              : "这次没有收到可展示的回答。可以修改问题后再发送。"}
                          </p>
                        )}
                      {isProjectID(episode) && (
                        <div className="flex flex-wrap items-center gap-2">
                          {!issue && episodeFailure && (
                            <p role="alert">
                              {(episodeFailure.code ===
                                "domain_contract_mismatch" ||
                                episodeFailure.code ===
                                  "domain_dependency_unavailable") &&
                              typeof episodeFailure.reason === "string" &&
                              /[\u3400-\u9fff]/.test(episodeFailure.reason)
                                ? episodeFailure.reason
                                : "本轮整集分镜已中断，可返回工作室核对已完成的场次。"}
                            </p>
                          )}
                          {sceneProgress &&
                            Number.isInteger(sceneProgress.scene) &&
                            Number.isInteger(sceneProgress.total) && (
                              <p role="status">
                                已完成第 {sceneProgress.scene} /{" "}
                                {sceneProgress.total} 场 ·{" "}
                                {String(sceneProgress.title ?? "")}
                              </p>
                            )}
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
                        <div className="space-y-1">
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
                      <ShotFieldProposal
                        snapshot={s}
                        projectID={projectID}
                        writable={writable}
                      />
                      <DraftDeliveryLinks
                        owner={c.ownerKey}
                        snapshot={s}
                        writable={writable}
                        projectID={projectID}
                      />
                      {onOpenSource && sources.length > 0 && (
                        <div
                          aria-label="本轮查阅的原文"
                          className="flex flex-wrap gap-1"
                        >
                          {sources.map((source) => (
                            <Button
                              key={source.key}
                              size="sm"
                              variant="outline"
                              onClick={() => onOpenSource(source)}
                            >
                              {source.key} · {source.title}
                            </Button>
                          ))}
                        </div>
                      )}
                      {[
                        ...transcript.slice(firstTools ? 1 : 0),
                        ...messages.map((message, index) => ({
                          kind: "reply" as const,
                          message,
                          index,
                        })),
                      ].map((item) => {
                        if (item.kind === "user")
                          return (
                            <ChatPanelUserMessage
                              key={item.id}
                              aria-label={
                                item.mode === "steer" ? "纠偏消息" : "追问消息"
                              }
                              className="max-w-[90%] wrap-anywhere"
                            >
                              <span className="block text-xs text-muted-foreground">
                                {item.mode === "steer" ? "纠偏" : "追问"} ·{" "}
                                {item.state === "included"
                                  ? "已纳入"
                                  : item.state === "queued"
                                    ? "已排队"
                                    : "未确认纳入"}
                              </span>
                              <p className="whitespace-pre-wrap">{item.text}</p>
                              {item.state === "unconfirmed" &&
                                writable &&
                                !c.active && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                      appendConversationDraft(c, item.text)
                                    }
                                  >
                                    放入草稿
                                  </Button>
                                )}
                            </ChatPanelUserMessage>
                          );
                        if (item.kind === "tools")
                          return (
                            <Marker key={item.id}>
                              <MarkerContent>{toolSummary(item)}</MarkerContent>
                            </Marker>
                          );
                        const saved = item.kind === "reply";
                        const message = saved ? item.message : item;
                        const index = saved ? item.index : -1;
                        const raw = message.text;
                        const plain = drama ? readableReply(raw) : raw;
                        const allowDraft =
                          saved &&
                          writable &&
                          latest &&
                          state.status === "completed" &&
                          c.canStartSubmission &&
                          !s.history_incomplete &&
                          !completedPayload?.truncated;
                        return (
                          <article
                            key={"reply-" + message.id}
                            className="group min-w-0"
                            aria-live={
                              !saved && streaming ? "polite" : undefined
                            }
                          >
                            {drama ? (
                              <StudioReply
                                text={raw}
                                live={!saved && !!streaming}
                                apply={allowDraft ? insertDraft : undefined}
                                className="min-w-0 text-[15px] leading-6 wrap-anywhere [&_a]:text-primary [&_a]:underline [&_li]:my-1 [&_p]:my-2 [&_pre]:overflow-x-auto"
                              />
                            ) : (
                              <MarkdownContent
                                value={raw}
                                className={
                                  standalone
                                    ? "min-w-0 text-sm leading-[1.375rem] wrap-anywhere"
                                    : "min-w-0 text-[15px] leading-relaxed wrap-anywhere"
                                }
                              />
                            )}
                            {saved && (
                              <>
                                {completedPayload?.truncated === true &&
                                  index === messages.length - 1 && (
                                    <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                                      <span>
                                        已达到本次输出上限，回复未完。
                                      </span>
                                      {writable && latest && !c.active && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() =>
                                            appendConversationDraft(
                                              c,
                                              "从上次中断处继续。",
                                            )
                                          }
                                        >
                                          续写到草稿
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                {!drama &&
                                index === messages.length - 1 &&
                                terminalStatuses.has(state.status) ? (
                                  <p className="mt-3 text-xs text-muted-foreground">
                                    以上内容由 AI 生成
                                  </p>
                                ) : null}
                                <footer className="mt-2 flex flex-wrap items-center gap-1">
                                  {index === messages.length - 1 && retryAction}
                                  {state.status === "completed" &&
                                    replyAction?.(plain, s.input)}
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className="pointer-coarse:min-h-11"
                                    aria-label="复制回复"
                                    title="复制回复"
                                    onClick={() => {
                                      void navigator.clipboard
                                        .writeText(plain)
                                        .then(
                                          () => setNotice("已复制回复"),
                                          () =>
                                            setNotice(
                                              "复制未完成，请选择文字复制",
                                            ),
                                        );
                                    }}
                                  >
                                    <Copy />
                                  </Button>
                                  <Button
                                    title="引用"
                                    aria-label="引用"
                                    disabled={!canEditDraft}
                                    className="max-md:size-11 pointer-coarse:size-11"
                                    variant="ghost"
                                    size="icon-sm"
                                    onClick={(event) => {
                                      quoteReply(
                                        event.currentTarget,
                                        s.root_run_id,
                                        message.id,
                                      );
                                    }}
                                  >
                                    <Quote />
                                  </Button>
                                  {state.status === "completed" &&
                                  plain.trim() &&
                                  (onDraftProjectMemory || onUseReply) ? (
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <Button
                                          variant="ghost"
                                          size="icon-sm"
                                          aria-label="更多回复操作"
                                        >
                                          <Ellipsis />
                                        </Button>
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent align="start">
                                        <DropdownMenuGroup>
                                          {onUseReply && (
                                            <DropdownMenuItem
                                              onSelect={() => onUseReply(plain)}
                                            >
                                              {useReplyLabel}
                                            </DropdownMenuItem>
                                          )}
                                          {onDraftProjectMemory && (
                                            <DropdownMenuItem
                                              onSelect={() =>
                                                onDraftProjectMemory(plain)
                                              }
                                            >
                                              草拟项目约定
                                            </DropdownMenuItem>
                                          )}
                                        </DropdownMenuGroup>
                                      </DropdownMenuContent>
                                    </DropdownMenu>
                                  ) : null}
                                </footer>
                              </>
                            )}
                          </article>
                        );
                      })}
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
                        <p
                          role="status"
                          className="text-sm text-muted-foreground"
                        >
                          执行恢复已暂停，请核对原任务记录后再继续。
                        </p>
                      )}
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
                                  onQuoteSelected?.();
                                }
                              : undefined
                          }
                        />
                      ) : (
                        canvasScene &&
                        canvasScene.createdCount > 0 && (
                          <Card size="sm">
                            <CardContent className="flex flex-wrap items-center justify-between gap-2">
                              <span
                                role="status"
                                className="flex items-center gap-2"
                              >
                                <LayoutGrid aria-hidden />
                                已自动同步 {canvasScene.createdCount}{" "}
                                个节点到画布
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
                      {questionID ? (
                        <RunInteractionCard
                          key={`${projectID}/${s.session_id}/${s.root_run_id}/${questionID}`}
                          projectID={projectID}
                          sessionID={s.session_id}
                          runID={s.root_run_id}
                          interactionID={questionID}
                          flow={previousFlow}
                          disabled={
                            !writable || c.stopping || !s.execution_available
                          }
                          reload={c.loadRun}
                        />
                      ) : interaction?.event_type === "interaction.resolved" ? (
                        <p
                          role="status"
                          className="text-sm text-muted-foreground"
                        >
                          {interactionNotice(interaction.payload.action)}
                        </p>
                      ) : null}
                      {state.status === "waiting_approval" && state.proposal ? (
                        <div
                          ref={latest ? approvalRef : undefined}
                          tabIndex={-1}
                          className="min-w-0 scroll-my-4"
                        >
                          <CreationApproval
                            key={`${projectID}/${state.proposal.proposal_id}/${state.proposal.candidate_hash}`}
                            canvasID={
                              writable &&
                              latest &&
                              c.session?.id === s.session_id &&
                              c.session.project_id === projectID
                                ? c.session.canvas_id
                                : undefined
                            }
                            proposal={state.proposal}
                            projectID={projectID}
                            disabled={!writable || !latest || c.stopping}
                            command={c.command}
                          />
                        </div>
                      ) : null}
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
                          <p className="text-sm text-muted-foreground">
                            生成任务可能已提交，可刷新原任务或在任务列表中查看。
                          </p>
                          <Button
                            variant="outline"
                            size="sm"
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
                      {!messages.length && retryAction && (
                        <footer>{retryAction}</footer>
                      )}
                      {issue && (
                        <p
                          role="status"
                          className="text-sm text-muted-foreground"
                        >
                          {issue.description}
                        </p>
                      )}
                      {evidenceFailure && (
                        <p
                          role="status"
                          className="text-sm text-muted-foreground"
                        >
                          {evidenceFailure}
                        </p>
                      )}
                      {s.history_incomplete ? (
                        <p className="text-xs text-muted-foreground">
                          此旧记录可能缺少早期消息，当前仅显示保留的公开内容。
                        </p>
                      ) : null}
                      {state.failure?.code ===
                      "conversation_reference_unavailable" ? (
                        <p className="text-sm text-muted-foreground">
                          历史参考当前不可访问，创作已停止。请核对权限，或新建对话继续。
                        </p>
                      ) : null}
                      {state.failure?.code === "agent_budget_exceeded" && (
                        <p className="text-sm text-muted-foreground">
                          未提交生成，请核对报价后重试。
                        </p>
                      )}
                      {state.failure?.code === "operation_not_admitted" && (
                        <p className="text-sm text-muted-foreground">
                          当前生成服务容量不足，本次清单未派单、未扣费。请稍后重新报价。
                        </p>
                      )}
                      {state.failure?.code === "project_memory_changed" ? (
                        <p className="text-sm text-muted-foreground">
                          项目约定已变更。请新建会话，按当前约定继续创作。
                        </p>
                      ) : null}
                      {state.failure?.code === "project_evidence_changed" ? (
                        <p className="text-sm text-muted-foreground">
                          {evidenceChangedMessage}
                        </p>
                      ) : null}
                      {!s.execution_available ? (
                        <p className="text-xs text-muted-foreground">
                          此记录使用的执行版本已不可用，可以查看历史。
                        </p>
                      ) : null}
                    </div>
                  </MessageScrollerItem>
                </Fragment>
              );
            })}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton className="pointer-coarse:size-11" />
        <span role="status" className="sr-only">
          {notice}
        </span>
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

type DeliveredCard = {
  node_id: string;
  title: string;
  kind?: string;
  shot_id?: string;
};

function DraftDeliveryLinks({
  owner,
  snapshot,
  writable,
  projectID,
}: {
  owner: string;
  snapshot: Pick<API.RunSnapshot, "events" | "root_run_id" | "session_id">;
  writable: boolean;
  projectID: string;
}) {
  const delivery = snapshot.events?.findLast(
    (event) => event.event_type === "run.completed",
  )?.payload.canvas_draft;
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
  return (
    <nav aria-label="本轮画布草稿" className="flex flex-wrap gap-2">
      {sourceHref && (
        <Button asChild size="sm" variant="ghost">
          <Link href={sourceHref}>
            {source?.version_span ? "查看项目剧本" : "查看原剧本选段"}
          </Link>
        </Button>
      )}
      {nodes.map((node) => (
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
    <Card size="sm" role="group" aria-label="创作确认">
      <CardHeader>
        <CardTitle>{isBatch ? "请确认生成清单" : "请确认创作方案"}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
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
                <li key={item.id} className="space-y-1 py-2 text-sm">
                  {(item.shotTitle || item.characterTitle) && (
                    <p className="font-medium wrap-anywhere">
                      {item.shotTitle ?? item.characterTitle}
                    </p>
                  )}
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0 font-medium wrap-anywhere">
                      {typeof label === "string" ? label : item.mode} ·{" "}
                      {item.model}
                    </span>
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
                      <p className="wrap-anywhere whitespace-pre-wrap">
                        {item.prompt}
                      </p>
                      {item.parameters && (
                        <p className="text-xs wrap-anywhere text-muted-foreground">
                          {item.parameters}
                        </p>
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
            <p className="text-sm">
              裁剪起点 {delivery.sourceStartMS / 1000} 秒 · 时长{" "}
              {delivery.durationMS / 1000} 秒
            </p>
            <p className="text-sm">
              {delivery.aspectRatio} · {delivery.fps} fps · {delivery.format}{" "}
              工程
            </p>
          </>
        ) : unreadableDelivery ? (
          <Alert role="alert">
            <AlertDescription>
              制作方案暂时无法读取，请重新生成方案。
            </AlertDescription>
          </Alert>
        ) : null}
        {batch ? (
          <p className="text-sm font-medium tabular-nums">
            {batch.credits
              ? `合计${batchCreditSummary(batch.total, batch.authorized)}`
              : `预计预留合计 ${money(batch.total)}`}
          </p>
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
            <p className="text-sm text-muted-foreground">
              {delivery
                ? "采用与导出不新增生成费用"
                : typeof proposal.quote_micros === "number"
                  ? `预计费用 ${money(proposal.quote_micros)}`
                  : "费用以正式报价为准"}
            </p>
          ))
        )}
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        <Button
          size="sm"
          disabled={
            disabled ||
            !!review.notice ||
            (needsQuote && (!single || !quoteReady)) ||
            unreadableDelivery ||
            (isBatch && (!batch || !availability.ready))
          }
          onClick={() => void command("approve")}
        >
          {batch
            ? `确认全部 ${batch.items.length} 项`
            : isProjectID(proposedOperation)
              ? "确认生成"
              : "批准方案"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void command("reject")}
        >
          驳回方案
        </Button>
      </CardFooter>
    </Card>,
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
