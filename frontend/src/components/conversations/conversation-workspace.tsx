"use client";
import { mediaBinding } from "@/components/generation/reference-source";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { useSpaceSwitchGuard } from "@/components/spaces/space-switch-guard";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  ConversationComposer,
  type ConversationComposerHandle,
  type DraftTextReference,
  paragraphTextReference,
} from "./conversation-composer";
import type { CreationType } from "@/components/generation/creation-types";
import { ConversationWelcome } from "./conversation-welcome";
import {
  draftText,
  isSameSkillVersion,
  isVersionedSkill,
  selectSkillVersion,
  type ConversationCanvasSceneSync,
} from "./conversation-state";
import { cn } from "cn";
import { ConversationThread } from "./conversation-thread";
import { useConversation, type ConversationOptions } from "./use-conversation";
import dynamic from "next/dynamic";
import type { ProjectSource } from "./project-citation";
import { CircleAlert } from "lucide-react";
import { FeedbackNotice } from "@/components/feedback/feedback-notice";
import { ConversationMessageSkeleton } from "@/components/layout/loading-state";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ProjectMemoryDialog } from "./project-memory-dialog";
import { PersonalMemoryDialog } from "./personal-memory-dialog";
import type { ReferenceBinding } from "@/components/generation/prompt-document";

const ProjectKnowledgeDialog = dynamic(() =>
  import("./project-knowledge-dialog").then((m) => m.ProjectKnowledgeDialog),
);
export type ConversationWorkspaceHandle = ConversationComposerHandle & {
  appendText: (text: string) => boolean;
};

export function ConversationWorkspace({
  ref,
  onChooseProject,
  onSessionTitleChange,
  headerActions,
  projectControl,
  projectSetting,
  alternateComposer,
  creationType = "agent",
  onApplyDirectExample,
  onLock,
  onUseReply,
  onOpenEpisode,
  onOpenCanvasScene,
  onAdoptResult,
  onAdoptText,
  onEpisodeProgress,
  replyAction,
  textReference,
  useReplyLabel,
  embedded = false,
  panel = false,
  panelEmptyMessage,
  compactEntry = false,
  initialSkillsOpen = false,
  homeGeneration = false,
  independent = false,
  ...options
}: ConversationOptions & {
  ref?: Ref<ConversationWorkspaceHandle>;
  onChooseProject: () => void;
  onSessionTitleChange?: (title?: string) => void;
  headerActions?: ReactNode;
  projectControl?: ReactNode;
  projectSetting?: ReactNode;
  alternateComposer?: ReactNode;
  creationType?: CreationType;
  onApplyDirectExample?: (prompt: string) => void;
  onLock?: (locked: boolean) => void;
  onUseReply?: (text: string) => void;
  onOpenEpisode?: (id: string) => void;
  onOpenCanvasScene?: (scene: ConversationCanvasSceneSync) => void;
  onAdoptResult?: (
    id: string,
    kind: string,
    revision?: number,
  ) => Promise<void> | void;
  onAdoptText?: (operationID: string, outputID: string) => Promise<void> | void;
  onEpisodeProgress?: (id: string) => void;
  replyAction?: (text: string, input?: API.AuthorizedInput) => ReactNode;
  textReference?: DraftTextReference;
  useReplyLabel?: string;
  embedded?: boolean;
  panel?: boolean | "canvas";
  panelEmptyMessage?: string | null;
  compactEntry?: boolean | "landing";
  initialSkillsOpen?: boolean;
  homeGeneration?: boolean;
}) {
  const c = useConversation({ ...options, independent });
  // A creator question is a known, durable wait. Keep other unresolved runs
  // and all submission/transport errors visible.
  const currentRun = c.activeRunID
    ? c.runMap[c.activeRunID]?.snapshot
    : undefined;
  const waiting =
    currentRun?.state.status === "running" &&
    currentRun.events?.findLast(
      (e) =>
        e.event_type === "interaction.requested" ||
        e.event_type === "interaction.resolved",
    )?.event_type === "interaction.requested";
  const unresolved = c.unresolved.some(
    (id) => !waiting || id !== currentRun?.root_run_id,
  );
  const sceneDelivery = c.activeRunID
    ? c.runMap[c.activeRunID]?.snapshot.events?.findLast(
        (event) => event.event_type === "episode.scene.completed",
      )
    : undefined;
  useEffect(() => {
    const episode = sceneDelivery?.payload.episode_id;
    if (typeof episode === "string") onEpisodeProgress?.(episode);
  }, [sceneDelivery, onEpisodeProgress]);
  useSpaceSwitchGuard(() => {
    if (c.phase !== "idle") return false;
    return draftText(c.draft).trim() || c.draft.references.length
      ? "unsent"
      : true;
  });
  useEffect(() => {
    onSessionTitleChange?.(c.session?.title);
  }, [c.session?.title, onSessionTitleChange]);
  useEffect(() => {
    onLock?.(c.phase !== "idle");
    return () => onLock?.(false);
  }, [c.phase, onLock]);
  const identity = `${options.ownerKey}/${options.projectID}/${options.sessionID ?? options.canvasID ?? "new"}`;
  const hasMessages = c.summaries.length > 0;
  const welcome = !embedded && !panel && !options.sessionID && !hasMessages;
  const authorized = options.enabled && options.writable !== false && !c.denied;
  const lastId = c.summaries.at(-1)?.root_run_id;
  const last = lastId ? c.runMap?.[lastId] : undefined;
  const showNext =
    hasMessages &&
    last?.snapshot.state.status === "completed" &&
    !last.snapshot.history_incomplete &&
    !c.active &&
    !c.methodFixed &&
    c.phase === "idle" &&
    !c.skillCatalogError &&
    !alternateComposer;
  const choices =
    authorized &&
    !c.skillsLoading &&
    !c.canvasDraft?.task &&
    !c.creationFlow?.flow
      ? c.skills.filter(isVersionedSkill).filter((skill) => skill.enabled)
      : [];
  const suggestedSkills = showNext
    ? (last.intent?.recommended_pins ?? [])
        .flatMap(({ name, digest }) => {
          const matches = choices.filter(
            (s) => s.builtin_name === name && s.resource_hash === digest,
          );
          return matches.length === 1 ? matches : [];
        })
        .filter((item, i, all) => all.indexOf(item) === i)
    : !hasMessages &&
        (homeGeneration || panel === "canvas" || options.generationKind)
      ? choices.slice(0, panel === "canvas" ? 5 : 4)
      : [];
  const [memory, setMemory] = useState<{
    project: string;
    statement: string;
  } | null>(null);
  const openMemory = (statement: string) =>
    setMemory({ project: options.projectID, statement });
  const [personalMemoryOpen, setPersonalMemoryOpen] = useState(false);
  const [knowledge, setKnowledge] = useState<{
    identity: string;
    initial?: ProjectSource;
  } | null>(null);
  const readable =
    options.enabled && !c.denied && !!options.projectID && !independent;
  const canPin =
    authorized &&
    !options.scriptEpisode &&
    !options.scriptExcerpt &&
    !options.canvasSelection &&
    !c.canvasDraft?.task &&
    !c.creationFlow?.flow &&
    !options.requiredPackage &&
    c.phase === "idle";
  const openKnowledge = (initial?: ProjectSource) =>
    setKnowledge({ identity, initial });
  const memoryAction =
    authorized && options.projectID && !independent ? (
      <Button
        variant="ghost"
        size="sm"
        data-size="toolbar"
        aria-label="项目记忆"
        title="项目记忆"
        onClick={() => openMemory("")}
      >
        项目记忆
      </Button>
    ) : null;
  const personalMemoryAction =
    readable && options.projectID && !independent ? (
      <Button
        variant="ghost"
        size="sm"
        data-size="toolbar"
        aria-label="个人偏好"
        title="个人记忆与偏好（仅自己可见）"
        onClick={() => setPersonalMemoryOpen(true)}
      >
        个人偏好
      </Button>
    ) : null;
  const projectActions = readable ? (
    <>
      {personalMemoryAction}
      {memoryAction}
      <Button
        variant="ghost"
        size="sm"
        data-size="toolbar"
        onClick={() => openKnowledge()}
      >
        项目知识库
      </Button>
    </>
  ) : null;
  const composer = useRef<ConversationComposerHandle>(null);
  const canReference =
    canPin && readable && !alternateComposer && !options.studioContext;
  const reading = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      reading.current?.abort();
      reading.current = null;
    },
    [identity, canReference],
  );

  async function referenceResult(
    assetID: string,
    kind: "image" | "video",
    revision?: number,
  ) {
    const target = composer.current;
    if (!canReference || !target) throw new Error("当前对话暂不可编辑");
    if (reading.current) throw new Error("请稍候，正在添加上一份参考");
    const request = new AbortController();
    reading.current = request;
    try {
      const { asset } = await readProjectMediaPreview(
        options.projectID,
        assetID,
        request.signal,
        { expected: { kind, revision } },
      );
      if (request.signal.aborted || target !== composer.current) return;
      if (!target.attachReference(mediaBinding(asset, "reference_" + kind)))
        throw new Error("当前对话暂不可编辑");
      target.focusPrompt();
    } catch {
      if (!request.signal.aborted)
        throw new Error("未能添加参考，请核对素材权限和当前对话。");
    } finally {
      if (reading.current === request) reading.current = null;
    }
  }
  useImperativeHandle(ref, () => ({
    focusPrompt: () => composer.current?.focusPrompt(),
    attachReference: (reference: ReferenceBinding) =>
      authorized && (composer.current?.attachReference(reference) ?? false),
    appendText: (text) => {
      if (!authorized || !text.trim()) return false;
      const entry = textReference?.(text);
      const content = entry
        ? c.draft.document.content.filter(
            (paragraph) =>
              paragraphTextReference(paragraph, textReference)?.key !==
              entry.key,
          )
        : c.draft.document.content;
      if (
        !content.some(
          (paragraph) =>
            paragraph.content?.length === 1 &&
            paragraph.content[0]?.type === "text" &&
            paragraph.content[0].text === text,
        )
      )
        c.changeDraft({
          ...c.draft,
          document: {
            ...c.draft.document,
            content: [
              ...(content.some((paragraph) => paragraph.content?.length)
                ? content
                : []),
              { type: "paragraph", content: [{ type: "text", text }] },
            ],
          },
        });
      return true;
    },
  }));
  const skillSuggestions = suggestedSkills.length > 0 && (
    <div
      role="group"
      aria-label="推荐技能"
      className={cn(
        "flex gap-2",
        (panel !== "canvas" || showNext) && "mt-3",
        homeGeneration
          ? "[scrollbar-width:none] justify-center-safe overflow-x-auto overscroll-x-contain [&>button]:shrink-0"
          : "flex-wrap justify-center",
      )}
    >
      {suggestedSkills.map((skill) => {
        const selected = c.settings.skills.some((pin) =>
          isSameSkillVersion(pin, skill),
        );
        return (
          <Button
            key={`${skill.skill_id}/${skill.version}`}
            variant={selected ? "secondary" : "outline"}
            size="sm"
            data-size="skill"
            className={cn(
              "rounded-full px-3.5 max-md:min-h-11",
              !selected &&
                panel !== "canvas" &&
                "bg-card/60 text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
            aria-pressed={selected}
            disabled={c.active || c.phase !== "idle"}
            onClick={() => {
              c.changeSettings({
                ...c.settings,
                skills: selected
                  ? c.settings.skills.filter(
                      (pin) => !isSameSkillVersion(pin, skill),
                    )
                  : selectSkillVersion(c.settings.skills, skill),
              });
              composer.current?.focusPrompt();
            }}
          >
            <span className="truncate">
              <span aria-hidden="true">/ </span>
              {skill.name || "创作技能"}
            </span>
          </Button>
        );
      })}
    </div>
  );
  return (
    <div
      data-conversation-welcome={welcome || undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-col",
        !embedded && !panel && "[--conversation-column:63.25rem]",
        embedded ? hasMessages && "h-[min(80dvh,900px)]" : "flex-1",
      )}
    >
      {c.evidenceSource && readable && (
        <div className="flex items-center gap-2 px-2 text-sm">
          <span>本轮引用 · {c.evidenceSource.title}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={c.phase !== "idle"}
            onClick={() => c.selectEvidence(null)}
          >
            移除引用
          </Button>
        </div>
      )}
      {readable && knowledge?.identity === identity && (
        <ProjectKnowledgeDialog
          key={identity}
          projectID={options.projectID}
          initial={knowledge.initial}
          onUnavailable={c.refreshEvidence}
          writable={authorized}
          onClose={() => setKnowledge(null)}
          onUse={
            canPin
              ? (source) => {
                  c.selectEvidence(source);
                  setKnowledge(null);
                  composer.current?.focusPrompt();
                }
              : undefined
          }
        />
      )}
      {c.historyLoading && !welcome ? (
        <span role="status" className="sr-only">
          正在读取对话…
        </span>
      ) : null}
      {authorized &&
      !options.studioContext &&
      !options.canvasID &&
      c.session?.canvas_id ? (
        <div className="flex justify-end px-2">
          <Button asChild variant="ghost" size="sm">
            <a
              href={`/canvas?${new URLSearchParams({ canvas_id: c.session.canvas_id })}`}
            >
              打开画布
            </a>
          </Button>
        </div>
      ) : null}
      {options.studioContext &&
      !hasMessages &&
      (c.phase === "submitting" || c.active) ? (
        <p
          role="status"
          className="flex-1 px-5 pt-6 text-sm text-muted-foreground"
        >
          正在发送…
        </p>
      ) : hasMessages ? (
        <ConversationThread
          drama={!!options.studioContext}
          conversation={c}
          writable={authorized}
          projectID={options.projectID}
          onUseReply={onUseReply}
          onOpenEpisode={onOpenEpisode}
          onOpenCanvasScene={onOpenCanvasScene}
          onAdoptResult={onAdoptResult}
          onAdoptText={onAdoptText}
          onReference={canReference ? referenceResult : undefined}
          onOpenSource={readable ? openKnowledge : undefined}
          replyAction={authorized ? replyAction : undefined}
          displayInput={
            textReference
              ? (text) =>
                  text
                    .split("\n")
                    .map((line) => textReference(line)?.label ?? line)
                    .join("\n")
              : undefined
          }
          onDraftProjectMemory={memoryAction ? openMemory : undefined}
          onOpenPersonalMemory={
            personalMemoryAction ? () => setPersonalMemoryOpen(true) : undefined
          }
          useReplyLabel={useReplyLabel}
        />
      ) : welcome ? (
        <ConversationWelcome
          key={creationType}
          mode={creationType}
          skills={
            authorized && !c.skillsLoading && !alternateComposer ? c.skills : []
          }
          selected={c.settings.skills}
          disabled={
            creationType === "agent"
              ? c.active || c.phase !== "idle"
              : !onApplyDirectExample
          }
          onSelect={(prompt, skill) => {
            if (creationType !== "agent") {
              onApplyDirectExample?.(prompt);
              return;
            }
            if (skill) {
              if (
                !c.settings.skills.some((pin) => isSameSkillVersion(pin, skill))
              ) {
                c.changeSettings({
                  ...c.settings,
                  skills: selectSkillVersion(c.settings.skills, skill),
                });
              }
            } else {
              const content = c.draft.document.content;
              const hasStarter = content.some(
                (paragraph) =>
                  paragraph.content?.length === 1 &&
                  paragraph.content[0]?.type === "text" &&
                  paragraph.content[0].text === prompt,
              );
              if (!hasStarter) {
                c.changeDraft({
                  ...c.draft,
                  document: {
                    ...c.draft.document,
                    content: [
                      ...(content.some((paragraph) => paragraph.content?.length)
                        ? content
                        : []),
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: prompt }],
                      },
                    ],
                  },
                });
              }
            }
            composer.current?.focusPrompt();
          }}
        />
      ) : c.historyLoading ? (
        <ConversationMessageSkeleton className="mx-auto w-full max-w-[800px] flex-1 px-4 py-6" />
      ) : !embedded ? (
        options.generationKind && skillSuggestions ? (
          <div className="flex flex-1 items-center justify-center">
            {skillSuggestions}
          </div>
        ) : panel === "canvas" && skillSuggestions ? (
          <Empty className="canvas-conversation-welcome">
            <EmptyHeader>
              <EmptyTitle>
                <h3>探索更多专业创作模式</h3>
              </EmptyTitle>
            </EmptyHeader>
            {skillSuggestions}
          </Empty>
        ) : panel && panelEmptyMessage === null ? (
          <div className="flex-1" />
        ) : panel && authorized && panelEmptyMessage ? (
          <p className="flex-1 px-3 py-2 text-sm text-muted-foreground">
            {panelEmptyMessage}
          </p>
        ) : panel && authorized && textReference ? (
          <div className="flex-1 space-y-1 overflow-y-auto py-2">
            <h3 className="text-base font-medium">想拍什么？</h3>
            <p className="text-sm text-muted-foreground">
              说说创意，或引用镜头和素材。
            </p>
          </div>
        ) : panel && authorized ? (
          <div className="flex flex-1 items-center justify-center px-4 text-center text-muted-foreground">
            聊聊你想创作什么。
          </div>
        ) : (
          <div className="flex-1" />
        )
      ) : null}
      {c.phase === "unknown" ||
      c.error ||
      c.connection !== "connected" ||
      (unresolved && !(options.studioContext && c.active)) ? (
        <div className="mx-auto mb-3 w-full max-w-[var(--conversation-column,1014px)] empty:hidden">
          <FeedbackNotice
            inline={Boolean(panel)}
            key={`${identity}/${c.phase === "unknown" ? "unknown" : c.error || c.connection}`}
            message={
              c.phase === "unknown"
                ? "发送结果待确认"
                : c.error ||
                  (unresolved
                    ? "任务结果待确认"
                    : c.connection === "recovering"
                      ? "正在恢复消息连接…"
                      : "消息连接已断开")
            }
            description={
              c.phase === "unknown"
                ? c.error ||
                  (c.canRetrySubmission
                    ? "草稿已保留，可重试发送。"
                    : "草稿已保留，请先查看状态。")
                : undefined
            }
            tone={
              c.phase === "unknown" ||
              c.connection !== "connected" ||
              unresolved
                ? "info"
                : "error"
            }
            action={{
              label:
                c.phase === "unknown" && c.canRetrySubmission
                  ? "重试发送"
                  : "查看状态",
              onClick: () => {
                if (c.phase === "unknown" && c.canRetrySubmission)
                  void c.send();
                else c.refresh();
              },
            }}
          />
        </div>
      ) : null}
      <div
        className={cn(
          "mx-auto w-full shrink-0",
          alternateComposer && "conversation-direct-surface",
          "max-w-[var(--conversation-column,1014px)]",
        )}
      >
        {c.modelCatalogError && !alternateComposer && (
          <div
            className="mb-2 flex items-center gap-2 px-2 text-sm text-muted-foreground"
            role="status"
          >
            <CircleAlert
              className="size-4 shrink-0 text-destructive"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">无法读取对话模型</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-size="toolbar"
              disabled={
                c.modelCatalogLoading ||
                c.phase !== "idle" ||
                c.checkingSubmission
              }
              onClick={c.retryModelCatalog}
            >
              {c.modelCatalogLoading ? "正在重试…" : "重试"}
            </Button>
          </div>
        )}
        {showNext && skillSuggestions}
        {options.writable === false ? (
          <p className="px-4 pb-4 text-sm text-muted-foreground">
            {panel ? "当前画布为只读。" : "当前空间为只读。"}
            {projectActions}
          </p>
        ) : (
          (alternateComposer ?? (
            <ConversationComposer
              drama={!!options.studioContext}
              key={identity}
              ref={composer}
              initialSkillsOpen={initialSkillsOpen}
              conversation={c}
              contextKey={identity}
              projectID={options.projectID}
              authorized={authorized}
              onChooseProject={onChooseProject}
              headerActions={
                <>
                  {headerActions}
                  {!textReference &&
                    !compactEntry &&
                    !homeGeneration &&
                    projectActions}
                </>
              }
              projectControl={projectControl}
              projectSetting={
                textReference || compactEntry || homeGeneration ? (
                  <>
                    {projectSetting}
                    {projectActions}
                  </>
                ) : (
                  projectSetting
                )
              }
              welcome={welcome}
              standalone={!panel && !embedded}
              compactEntry={compactEntry}
              panel={panel}
              homeGeneration={homeGeneration || (!panel && !embedded)}
              showIdleLight={embedded && homeGeneration}
              textReference={textReference}
            />
          ))
        )}
        {!hasMessages &&
          homeGeneration &&
          panel !== "canvas" &&
          skillSuggestions}
        {alternateComposer && projectActions}
      </div>
      {authorized && memory && memory.project === options.projectID && (
        <ProjectMemoryDialog
          projectID={memory.project}
          initialStatement={memory.statement}
          onClose={() => setMemory(null)}
        />
      )}
      {readable && personalMemoryOpen && options.projectID && (
        <PersonalMemoryDialog
          projectID={options.projectID}
          onClose={() => setPersonalMemoryOpen(false)}
          onOpenProjectMemory={
            memoryAction
              ? () => {
                  setPersonalMemoryOpen(false);
                  openMemory("");
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
