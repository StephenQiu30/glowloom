"use client";
import { Alert, AlertDescription } from "@/components/ui/alert";
import Link from "next/link";
import { isProjectID } from "@/components/projects/project";
import { SceneTimelineAction } from "./scene-timeline-action";
import { ShotVideoAction } from "./shot-video-action";
import { ShotFieldProposal } from "./shot-field-proposal";
import { Fragment, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Ellipsis, Copy, LayoutGrid, Quote, RefreshCw } from "lucide-react";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Message,
  MessageContent,
  MessageFooter,
} from "@/components/ui/message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Attachment, AttachmentMedia } from "@/components/ui/attachment";
import {
  Trace,
  TraceLine,
  TraceIcon,
  TraceTitle,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@/components/ui/trace";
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
import { creationModeLabel } from "@/components/generation/creation-contract";
import { money } from "@/components/generation/contracts";
import type { ConversationController } from "./use-conversation";
import {
  evidenceHidden,
  terminalStatuses,
  isApprovalOutcomeUnknown,
  canRegenerateConversationRun,
  operationBatchCandidateKind,
  readCanvasSceneApplied,
  readCompletedOperationIds,
  readIntentClassified,
  readMemoryUpdates,
  readOperationBatch,
  readShotDeliveryProposal,
  readTaskPlan,
  runBuiltinSkillLabels,
  shotDeliveryCandidateKind,
  type ConversationCanvasSceneSync,
} from "./conversation-state";
import { deleteAgentMemoryPreference } from "@/api/agent";
import { readErrorMessage } from "@/lib/read-error";
import { ConversationProduction } from "./conversation-production";
import { ConversationResults } from "./conversation-result";
import { projectSource, type ProjectSource } from "./project-citation";
import { TaskPlanCard } from "./task-plan-card";
const labels: Record<string, string> = {
  accepted: "已受理",
  running: "正在创作",
  waiting_approval: "等待确认方案",
  waiting_delivery: "等待制作产物",
  paused: "已暂停",
  failed: "本轮未完成",
  stopped: "已停止",
  completed: "已完成",
  needs_reconciliation: "原任务结果待核对",
  rejected: "方案已驳回",
};
const roleLabels: Record<string, string> = {
  script: "编剧",
  art: "美术",
  storyboard: "分镜",
  shot: "镜头",
  voice: "声音",
  edit: "剪辑",
  qa: "质检",
};
const evidenceChangedMessage =
  "之前使用的项目证据已变更或不可访问。请新建会话并选择当前来源。";

export function ConversationThread({
  conversation: c,
  drama = false,
  projectID,
  writable = false,
  onUseReply,
  onOpenEpisode,
  onOpenCanvasScene,
  onAdoptResult,
  onOpenSource,
  replyAction,
  displayInput,
  onDraftProjectMemory,
  onOpenPersonalMemory,
  useReplyLabel = "作为剧本草稿",
}: {
  conversation: ConversationController;
  drama?: boolean;
  projectID: string;
  writable?: boolean;
  onUseReply?: (text: string) => void;
  onOpenSource?: (source: ProjectSource) => void;
  onOpenEpisode?: (id: string) => void;
  onOpenCanvasScene?: (scene: ConversationCanvasSceneSync) => void;
  onAdoptResult?: (id: string, kind: string) => Promise<void> | void;
  replyAction?: (text: string, input?: API.AuthorizedInput) => React.ReactNode;
  displayInput?: (text: string) => string;
  onDraftProjectMemory?: (text: string) => void;
  onOpenPersonalMemory?: () => void;
  useReplyLabel?: string;
}) {
  const [notice, setNotice] = useState("");
  const [revokingPrefIds, setRevokingPrefIds] = useState<
    Record<string, "pending" | "revoked">
  >({});
  async function revokePreference(prefId: string) {
    if (
      revokingPrefIds[prefId] === "pending" ||
      revokingPrefIds[prefId] === "revoked"
    ) {
      return;
    }
    setRevokingPrefIds((prev) => ({ ...prev, [prefId]: "pending" }));
    try {
      await deleteAgentMemoryPreference({ pid: projectID, prefId });
      setRevokingPrefIds((prev) => ({ ...prev, [prefId]: "revoked" }));
    } catch (cause) {
      setNotice(readErrorMessage(cause));
      setRevokingPrefIds((prev) => {
        const next = { ...prev };
        delete next[prefId];
        return next;
      });
    }
  }
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <MessageScroller className="flex-1">
        <MessageScrollerViewport aria-label="对话消息" preserveScrollOnPrepend>
          <MessageScrollerContent
            className={
              drama
                ? "mx-auto w-full gap-6 px-5 pt-4 pb-6"
                : "mx-auto w-full max-w-[var(--conversation-column,1014px)] gap-6 pt-4 pb-8"
            }
          >
            {c.hasOlderRuns ? (
              <MessageScrollerItem messageId="load-older">
                <Button variant="ghost" onClick={() => void c.loadOlderRuns()}>
                  加载更早对话
                </Button>
              </MessageScrollerItem>
            ) : null}
            {c.summaries.map((summary) => {
              const run = c.runMap[summary.root_run_id];
              if (!run)
                return (
                  <MessageScrollerItem
                    messageId={summary.root_run_id}
                    key={summary.root_run_id}
                  >
                    {c.failedHistory?.includes(summary.root_run_id) ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void c.loadRun(summary.root_run_id)}
                      >
                        <RefreshCw /> 重新读取这轮对话
                      </Button>
                    ) : (
                      <span
                        role="status"
                        className="text-sm text-muted-foreground motion-safe:animate-pulse"
                      >
                        正在读取对话…
                      </span>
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
              const evidenceFailure =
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
              const skillLabels =
                typeof domain?.title === "string"
                  ? [domain.title]
                  : runBuiltinSkillLabels(s.manifest, c.skills);
              const delivery = readShotDeliveryProposal(
                state.proposal?.candidate,
              );
              const batch = readOperationBatch(state.proposal);
              const isBatch =
                state.proposal?.candidate.kind === operationBatchCandidateKind;
              const unreadableDelivery =
                state.proposal?.candidate.kind === shotDeliveryCandidateKind &&
                !delivery;
              const unknownApproval = isApprovalOutcomeUnknown(state);
              const status = unknownApproval
                ? "原任务提交结果待核对"
                : latest && c.stopping
                  ? "正在停止，等待执行回执"
                  : (labels[state.status] ?? "正在同步状态");
              const messages = [
                ...new Map(
                  run.messages
                    .filter((p) => p.kind === "assistant")
                    .map((p) => [p.message_id, p.message_id]),
                ).keys(),
              ].map((id) => ({
                id,
                text: run.messages
                  .filter((p) => p.message_id === id)
                  .sort((a, b) => a.part_index - b.part_index)
                  .map((p) => p.content)
                  .join(""),
              }));
              const reasoningMessages = drama
                ? []
                : [
                    ...new Map(
                      run.messages
                        .filter((p) => p.kind === "reasoning")
                        .map((p) => [p.message_id, p.message_id]),
                    ).keys(),
                  ]
                    .map((id) => ({
                      id,
                      text: run.messages
                        .filter((p) => p.message_id === id)
                        .sort((a, b) => a.part_index - b.part_index)
                        .map((p) => p.content)
                        .join(""),
                    }))
                    .filter((item) => item.text.trim().length > 0);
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
              const intent =
                run.intent ?? readIntentClassified(completedPayload?.intent);
              const taskPlan =
                run.taskPlan ?? readTaskPlan(completedPayload?.task_plan);
              const completedOperationIds =
                readCompletedOperationIds(completedPayload);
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
              const liveThinking = Boolean(
                streaming &&
                (streaming.reasoningActive ||
                  streaming.activeTools.length > 0 ||
                  streaming.activeDelegation !== null),
              );
              const hasReasoningTrace =
                reasoningMessages.length > 0 ||
                (!drama && Boolean(streaming?.reasoning.trim())) ||
                liveThinking;
              const retryAction =
                canRegenerateConversationRun(s) &&
                s.input &&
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
                  <MessageScrollerItem messageId={s.root_run_id} scrollAnchor>
                    <Message align="end" aria-label="用户消息">
                      <MessageContent>
                        <Bubble align="end" variant="muted">
                          <BubbleContent className="px-4 py-3">
                            {skillLabels.length > 0 ? (
                              <p className="mb-2 inline-flex items-center rounded-md bg-background/60 px-2 py-0.5 text-xs text-muted-foreground">
                                技能 · {skillLabels.join("、")}
                              </p>
                            ) : null}
                            {s.retry_of_run_id ? (
                              <p className="mb-2 text-xs text-muted-foreground">
                                重新生成 · 保留原尝试
                              </p>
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
                                {s.input.quote.text}
                              </blockquote>
                            ) : null}
                          </BubbleContent>
                        </Bubble>
                      </MessageContent>
                    </Message>
                  </MessageScrollerItem>
                  <MessageScrollerItem
                    messageId={`${s.root_run_id}/reply`}
                    aria-label={`第${summary.accepted_revision}轮回复`}
                  >
                    <Message>
                      <MessageContent className={drama ? "gap-2" : "gap-4"}>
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
                        {drama &&
                        latest &&
                        !messages.length &&
                        !streaming?.text &&
                        !hasReasoningTrace &&
                        !taskPlan &&
                        !terminalStatuses.has(state.status) &&
                        c.active &&
                        !c.stopping &&
                        !unknownApproval &&
                        (state.status === "running" ||
                          state.status === "queued") &&
                        !state.plan?.length &&
                        !state.delegations?.length ? (
                          <p
                            role="status"
                            className="flex items-center gap-2 text-sm text-muted-foreground"
                          >
                            <span
                              aria-hidden
                              className="size-2 animate-pulse rounded-full bg-current motion-reduce:animate-none"
                            />
                            {state.status === "queued"
                              ? "正在排队…"
                              : episode
                                ? "正在制作分镜…"
                                : "正在思考…"}
                          </p>
                        ) : state.plan?.length || state.delegations?.length ? (
                          <Trace>
                            <TraceCollapsible>
                              <TraceCollapsibleTrigger className="min-h-8 pointer-coarse:min-h-11">
                                <TraceLine role={latest ? "status" : undefined}>
                                  {status}
                                </TraceLine>
                              </TraceCollapsibleTrigger>
                              <TraceCollapsibleContent>
                                <ol className="space-y-2">
                                  {state.plan?.map((item) => (
                                    <li key={item.id}>
                                      {item.title}
                                      <span className="ml-2 text-xs text-muted-foreground">
                                        {labels[item.status] ?? item.status}
                                      </span>
                                    </li>
                                  ))}
                                </ol>
                                {state.delegations?.map((item) => (
                                  <p
                                    key={item.task_id}
                                    className="mt-2 text-muted-foreground"
                                  >
                                    {roleLabels[item.role] ?? "专业任务"} ·{" "}
                                    {labels[item.status] ?? item.status}
                                  </p>
                                ))}
                              </TraceCollapsibleContent>
                            </TraceCollapsible>
                          </Trace>
                        ) : drama &&
                          (messages.length ||
                            Boolean(streaming?.text) ||
                            hasReasoningTrace) &&
                          (state.status === "completed" ||
                            state.status === "running") ? null : (
                          <p
                            role={latest ? "status" : undefined}
                            className="text-sm text-muted-foreground"
                          >
                            {status}
                          </p>
                        )}
                        {drama &&
                          state.status === "failed" &&
                          !messages.length &&
                          !episode &&
                          !evidenceFailure && (
                            <p className="text-sm leading-6">
                              {c.unresolved.length
                                ? "这次请求还没有收到完整回执。请先查看状态，避免重复提交。"
                                : "这次没有收到可展示的回答。可以修改问题后再发送。"}
                            </p>
                          )}
                        {isProjectID(episode) && (
                          <div className="flex flex-wrap items-center gap-2">
                            {episodeFailure && (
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
                            {memoryUpdates.map((item) => {
                              const revokeState =
                                revokingPrefIds[item.preference.id];
                              const scopeLabel =
                                item.preference.scope === "project"
                                  ? "本项目个人偏好"
                                  : "全局个人偏好";
                              return (
                                <div
                                  key={`${item.action}:${item.preference.id}`}
                                  role="status"
                                  className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                                >
                                  <span>
                                    {item.action === "deleted" ||
                                    revokeState === "revoked"
                                      ? `已遗忘偏好：${item.preference.pref_key}`
                                      : `已记住${scopeLabel}：${item.preference.pref_key} — ${item.preference.pref_value}`}
                                  </span>
                                  {item.action === "saved" &&
                                    revokeState !== "revoked" && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={revokeState === "pending"}
                                        onClick={() =>
                                          void revokePreference(
                                            item.preference.id,
                                          )
                                        }
                                      >
                                        {revokeState === "pending"
                                          ? "撤销中…"
                                          : "撤销"}
                                      </Button>
                                    )}
                                  {onOpenPersonalMemory && (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      onClick={onOpenPersonalMemory}
                                    >
                                      管理偏好
                                    </Button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <ShotFieldProposal
                          snapshot={s}
                          projectID={projectID}
                          writable={writable}
                        />
                        <DraftDeliveryLinks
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
                        {taskPlan && taskPlan.steps.length > 0 && (
                          <TaskPlanCard
                            plan={taskPlan}
                            intent={intent}
                            active={
                              state.status === "running" ||
                              state.status === "queued" ||
                              state.status === "accepted"
                            }
                          />
                        )}
                        {drama && liveThinking && !taskPlan?.steps.length ? (
                          <Trace>
                            <TraceLine role="status" status="running">
                              <TraceTitle>
                                {streaming?.activeDelegation
                                  ? `正在处理${roleLabels[streaming.activeDelegation.role] ?? "专业任务"}…`
                                  : streaming?.activeTools.length
                                    ? "正在处理创作任务…"
                                    : "正在分析请求…"}
                              </TraceTitle>
                            </TraceLine>
                          </Trace>
                        ) : !drama && hasReasoningTrace ? (
                          <Trace>
                            <TraceCollapsible defaultOpen={liveThinking}>
                              <TraceCollapsibleTrigger className="min-h-8 pointer-coarse:min-h-11">
                                <TraceLine
                                  status={liveThinking ? "running" : undefined}
                                >
                                  <TraceTitle>
                                    {streaming?.activeDelegation
                                      ? `正在委派${roleLabels[streaming.activeDelegation.role] ?? "专业任务"}…`
                                      : streaming?.activeTools.length
                                        ? `正在调用工具：${streaming.activeTools.map((tool) => tool.name).join("、")}`
                                        : streaming?.reasoningActive
                                          ? "正在思考…"
                                          : "思考过程"}
                                  </TraceTitle>
                                </TraceLine>
                              </TraceCollapsibleTrigger>
                              {(reasoningMessages.length > 0 ||
                                Boolean(streaming?.reasoning.trim())) && (
                                <TraceCollapsibleContent>
                                  <div className="flex flex-col gap-2 text-xs whitespace-pre-wrap">
                                    {reasoningMessages.length > 0 ? (
                                      reasoningMessages.map((item) => (
                                        <p key={item.id}>{item.text}</p>
                                      ))
                                    ) : (
                                      <p>{streaming?.reasoning}</p>
                                    )}
                                  </div>
                                </TraceCollapsibleContent>
                              )}
                            </TraceCollapsible>
                          </Trace>
                        ) : null}
                        {!messages.length && streaming?.text ? (
                          <article className="group min-w-0" aria-live="polite">
                            <MarkdownContent
                              value={streaming.text}
                              className={
                                drama
                                  ? "min-w-0 text-[15px] leading-6 wrap-anywhere [&_a]:text-primary [&_a]:underline [&_li]:my-1 [&_p]:my-2 [&_pre]:overflow-x-auto"
                                  : "break-words"
                              }
                            />
                          </article>
                        ) : null}
                        {messages.map((message, index) => (
                          <article key={message.id} className="group min-w-0">
                            <MarkdownContent
                              value={message.text}
                              className={
                                drama
                                  ? "min-w-0 text-[15px] leading-6 wrap-anywhere [&_a]:text-primary [&_a]:underline [&_li]:my-1 [&_p]:my-2 [&_pre]:overflow-x-auto"
                                  : "break-words"
                              }
                            />
                            {!drama && terminalStatuses.has(state.status) ? (
                              <p className="mt-3 text-xs text-muted-foreground">
                                以上内容由 AI 生成
                              </p>
                            ) : null}
                            <MessageFooter className="mt-2 flex-wrap gap-1 px-0">
                              {index === messages.length - 1 && retryAction}
                              {state.status === "completed" &&
                                replyAction?.(message.text, s.input)}
                              {!drama &&
                                onDraftProjectMemory &&
                                state.status === "completed" &&
                                message.text.trim() && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                      onDraftProjectMemory(message.text)
                                    }
                                  >
                                    草拟项目约定
                                  </Button>
                                )}
                              {!drama &&
                                onUseReply &&
                                state.status === "completed" &&
                                message.text.trim() && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => onUseReply(message.text)}
                                  >
                                    {useReplyLabel}
                                  </Button>
                                )}
                              <Button
                                variant="ghost"
                                size="sm"
                                className="pointer-coarse:min-h-11"
                                aria-label="复制回复"
                                title="复制回复"
                                onClick={() => {
                                  void navigator.clipboard
                                    .writeText(message.text)
                                    .then(
                                      () => setNotice("已复制回复"),
                                      () =>
                                        setNotice("复制未完成，请选择文字复制"),
                                    );
                                }}
                              >
                                <Copy className="size-3.5" />
                                {!drama && "复制"}
                              </Button>
                              <Button
                                title="引用"
                                aria-label="引用"
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  void c.quoteMessage(s.root_run_id, message.id)
                                }
                              >
                                <Quote className="size-3.5" />
                                {!drama && "引用"}
                              </Button>
                              {drama &&
                              state.status === "completed" &&
                              message.text.trim() &&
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
                                    {onUseReply && (
                                      <DropdownMenuItem
                                        onSelect={() =>
                                          onUseReply(message.text)
                                        }
                                      >
                                        {useReplyLabel}
                                      </DropdownMenuItem>
                                    )}
                                    {onDraftProjectMemory && (
                                      <DropdownMenuItem
                                        onSelect={() =>
                                          onDraftProjectMemory(message.text)
                                        }
                                      >
                                        草拟项目约定
                                      </DropdownMenuItem>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : null}
                            </MessageFooter>
                          </article>
                        ))}
                        <ConversationResults
                          projectID={projectID}
                          messages={run.messages}
                          operationIDs={completedOperationIds}
                          onAdopt={onAdoptResult}
                          onReuse={(draft) => c.changeDraft(draft)}
                        />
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
                        {canvasScene && canvasScene.createdCount > 0 && (
                          <Card size="sm">
                            <CardContent className="flex flex-wrap items-center justify-between gap-2">
                              <Trace className="w-auto flex-1">
                                <TraceLine role="status">
                                  <TraceIcon>
                                    <LayoutGrid />
                                  </TraceIcon>
                                  <span>
                                    已自动同步 {canvasScene.createdCount}{" "}
                                    个节点到画布
                                  </span>
                                </TraceLine>
                              </Trace>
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
                        )}
                        {state.status === "waiting_approval" &&
                        state.proposal ? (
                          <Card size="sm" role="group" aria-label="创作确认">
                            <CardHeader>
                              <CardTitle>
                                {isBatch ? "请确认生成清单" : "请确认创作方案"}
                              </CardTitle>
                            </CardHeader>
                            <CardContent className="flex flex-col gap-3">
                              <GenerationReminder
                                reasons={state.proposal.candidate.reminder_reasons}
                              />
                              {batch ? (
                                <ol
                                  aria-label="待确认的生成任务"
                                  className="divide-y"
                                >
                                  {batch.items.map((item) => {
                                    const label = creationModeLabel(item.mode);
                                    return (
                                      <li
                                        key={item.id}
                                        className="space-y-1 py-2 text-sm"
                                      >
                                        <div className="flex items-baseline justify-between gap-3">
                                          <span className="min-w-0 font-medium wrap-anywhere">
                                            {typeof label === "string"
                                              ? label
                                              : item.mode}{" "}
                                            · {item.model}
                                          </span>
                                          <span className="shrink-0 tabular-nums">
                                            {money(item.quote)}
                                          </span>
                                        </div>
                                        <p className="wrap-anywhere whitespace-pre-wrap">
                                          {item.prompt}
                                        </p>
                                        {item.parameters && (
                                          <p className="text-xs wrap-anywhere text-muted-foreground">
                                            {item.parameters}
                                          </p>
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
                                    裁剪起点 {delivery.sourceStartMS / 1000} 秒
                                    · 时长 {delivery.durationMS / 1000} 秒
                                  </p>
                                  <p className="text-sm">
                                    {delivery.aspectRatio} · {delivery.fps} fps
                                    · {delivery.format} 工程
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
                                  预计预留合计 {money(batch.total)}
                                </p>
                              ) : (
                                !isBatch && (
                                  <p className="text-sm text-muted-foreground">
                                    {delivery
                                      ? "采用与导出不新增生成费用"
                                      : typeof state.proposal.quote_micros ===
                                          "number"
                                        ? `预计费用 ${money(state.proposal.quote_micros)}`
                                        : "费用以正式报价为准"}
                                  </p>
                                )
                              )}
                            </CardContent>
                            <CardFooter className="flex-wrap gap-2">
                              <Button
                                size="sm"
                                disabled={
                                  !writable ||
                                  !latest ||
                                  c.stopping ||
                                  unreadableDelivery ||
                                  (isBatch && !batch)
                                }
                                onClick={() => void c.command("approve")}
                              >
                                {batch
                                  ? `确认全部 ${batch.items.length} 项`
                                  : "批准方案"}
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={!writable || !latest || c.stopping}
                                onClick={() => void c.command("reject")}
                              >
                                驳回方案
                              </Button>
                            </CardFooter>
                          </Card>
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
                        ) : latest &&
                          (state.status === "needs_reconciliation" ||
                            (state.status === "failed" &&
                              (!drama || c.unresolved.length > 0))) ? (
                          <Button
                            variant="outline"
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
                        {!messages.length && retryAction}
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
                      </MessageContent>
                    </Message>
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
  snapshot,
  writable,
  projectID,
}: {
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
            node.kind === "shot" &&
            (node.shot_id === undefined || isProjectID(node.shot_id)) && (
              <ShotVideoAction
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
        sourceHref &&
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
