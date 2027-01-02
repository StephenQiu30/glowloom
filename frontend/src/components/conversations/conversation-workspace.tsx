"use client";
import { Typeset } from "@/components/ui/typeset";
import { canvasConversationHref } from "@/components/canvas/assistant/canvas-conversation";
import {
  RunInputComposer,
  appendConversationDraft,
} from "./run-input-composer";
import { ContextRing } from "./context-ring";
import { RunInputWithdrawals } from "./run-input-withdrawals";
import { mediaBinding } from "@/components/generation/reference-source";
import {
  ThreadReceipts,
  resultReferenceError,
} from "@/components/generation/thread-receipts";
import { planningMediaAdvice } from "@/components/generation/planning-references";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { useSpaceSwitchGuard } from "@/components/spaces/space-switch-guard";
import {
  useEffect,
  useId,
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
import { StudioProgress } from "./studio-progress";
import type { ConversationFilter } from "./conversation-filter";
import type {
  DirectReuse,
  DirectReferenceTarget,
} from "./conversation-direct-composer";
import { ConversationThread, type PanelTask } from "./conversation-thread";
import { useCanvasOperationReceipt } from "./canvas-approval";
import {
  continuitySkill,
  ReviewScope,
  DraftEpisode,
  type StudioEpisodes,
} from "./studio-episodes";
import { useConversation, type ConversationOptions } from "./use-conversation";
import dynamic from "next/dynamic";
import type { ProjectSource } from "./project-citation";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import { EmptyDescription } from "@/components/ui/empty";
import { FieldSet, FieldDescription } from "@/components/ui/field";
import { FeedbackNotice } from "@/components/feedback/feedback-notice";
import { Button } from "@/components/ui/button";
import { ChevronDown } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  EmptyState,
  EmptyStateGreeting,
  EmptyStateSuggestion,
  EmptyStateSuggestions,
} from "@/components/ui/assistant-ui/elements/empty-state";
import { ConnectionState } from "@/components/ui/assistant-ui/elements/connection-state";
import { ConversationHistorySkeleton } from "@/components/layout/loading-state";
import { ConversationPending } from "./conversation-activity";
import { pendingInteraction } from "./conversation-live";
import { ComposerSend } from "@/components/ui/assistant-ui/elements/composer";
import { ProjectMemoryDialog } from "./project-memory-dialog";
import { PersonalMemoryDialog } from "./personal-memory-dialog";
import type { ReferenceBinding } from "@/components/generation/prompt-document";

const ProjectKnowledgeDialog = dynamic(() =>
  import("./project-knowledge-dialog").then((m) => m.ProjectKnowledgeDialog),
);
export type ConversationWorkspaceHandle = ConversationComposerHandle & {
  appendText: (text: string) => boolean;
};

export type PanelSkill = { builtinName: string; includePrompt?: boolean };
type ChoosePrompt = (prompt: string, skill: PanelSkill) => void;

// A shortcut can open a review dialog or edit the next message. Never submit it.
const productionPrompts = [
  [
    "资产拆解",
    "请按角色、场景和道具整理当前剧本的制作清单，标明出现的集数和出处。",
    "bookAssets",
  ],
  ["制作进度", "我们上次做到哪里了？"],
  ["连戏审查", "请检查角色造型、道具和时间线的连贯性，引用对应原文。"],
  ["诊断剧本", "请找出当前剧本最影响剧情的两个问题，引用原文并给出改写建议。"],
] as const;

function PanelWelcome({
  render,
  onChoose,
}: {
  render: (choose: ChoosePrompt) => ReactNode;
  onChoose: ChoosePrompt;
}) {
  return render(onChoose);
}

// Radix renders menus in portals. Keep their triggers mounted until focus
// or a pointer actually moves outside this React subtree.
function useCanvasEntryFocus(enabled: boolean) {
  const [editing, setEditing] = useState(false);
  const entry = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = entry.current;
    if (!enabled || !editing || !root) return;
    const dismiss = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node) || root.contains(target)) return;
      for (const trigger of root.querySelectorAll("[aria-controls]")) {
        const id = trigger.getAttribute("aria-controls");
        if (id && document.getElementById(id)?.contains(target)) return;
      }
      setEditing(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
    };
  }, [enabled, editing]);
  if (!enabled) return;
  return {
    ref: entry,
    "data-canvas-start": editing ? "editing" : "idle",
    onFocusCapture: () => setEditing(true),
  };
}

export function ConversationWorkspace({
  ref,
  promptFocusRequest,
  restorePromptAfterScene = false,
  onChooseProject,
  onSessionTitleChange,
  headerActions,
  projectControl,
  projectSetting,
  alternateComposer,
  creationType = "agent",
  onApplyDirectExample,
  onDirectSettled,
  directReferenceTarget,
  onEditOperation,
  filter,
  onClearFilter,
  onLock,
  onUseReply,
  onBookAssets,
  scriptEpisodes,
  onOpenEpisode,
  onOpenCanvasScene,
  onAdoptResult,
  onAdoptText,
  onEpisodeProgress,
  replyAction,
  textReference,
  useReplyLabel,
  embedded = false,
  preparingScope = false,
  panel = false,
  panelEmptyMessage,
  panelWelcome,
  panelTask,
  compactEntry = false,
  initialSkillsOpen = false,
  initialPreferencesOpen = false,
  homeGeneration = false,
  independent = false,
  ...options
}: ConversationOptions & {
  ref?: Ref<ConversationWorkspaceHandle>;
  promptFocusRequest?: number;
  restorePromptAfterScene?: boolean;
  onChooseProject: () => void;
  onSessionTitleChange?: (title?: string) => void;
  headerActions?: ReactNode;
  projectControl?: ReactNode;
  projectSetting?: ReactNode;
  alternateComposer?: (
    projectActions: ReactNode,
    settingsTriggerId: string,
  ) => ReactNode;
  creationType?: CreationType;
  onApplyDirectExample?: (prompt: string) => void;
  onDirectSettled?: (id: string) => void;
  directReferenceTarget?: DirectReferenceTarget | null;
  onEditOperation?: (request: DirectReuse) => void;
  filter?: ConversationFilter;
  onClearFilter?: () => void;
  onLock?: (locked: boolean) => void;
  onUseReply?: (text: string) => void;
  onBookAssets?: () => void;
  scriptEpisodes?: StudioEpisodes;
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
  preparingScope?: boolean;
  panel?: boolean | "canvas";
  panelEmptyMessage?: string | null;
  panelWelcome?: (choose: ChoosePrompt) => ReactNode;
  /** Keep a project task mounted when the creator switches back to the thread. */
  panelTask?: PanelTask & { method?: API.SkillVersion };
  compactEntry?: boolean;
  initialSkillsOpen?: boolean;
  initialPreferencesOpen?: boolean;
  homeGeneration?: boolean;
}) {
  const scenePrompt = useRef<string | null>(null);
  const c = useConversation({
    ...options,
    onCanvasSceneApplied(scene): void {
      if (restorePromptAfterScene && scene.focusNodeId)
        scenePrompt.current = c.activeRunID;
      options.onCanvasSceneApplied?.(scene);
    },
    independent,
    includeOperations: !embedded && !panel,
  });
  // An outstanding submission with a healthy live owner is expected. Keep
  // other unresolved runs and every transport/submission error visible.
  const currentRun = c.activeRunID
    ? c.runMap[c.activeRunID]?.snapshot
    : undefined;
  useCanvasOperationReceipt(
    options.projectID,
    c.denied ? undefined : c.session,
    currentRun,
  );
  const actionRef = useRef<HTMLDivElement>(null);
  const question = pendingInteraction(currentRun);
  const waiting = Boolean(
    question ||
    (currentRun?.state.status === "waiting_approval" &&
      currentRun.state.proposal),
  );
  const running =
    currentRun?.state.status === "running" &&
    currentRun.execution_available &&
    c.connection === "connected";
  const unresolved = c.unresolved.some(
    (id) =>
      id !== currentRun?.root_run_id ||
      !(waiting || running || c.verifyingCompletion),
  );
  const sceneDelivery = currentRun?.events?.findLast(
    (e) => e.event_type === "episode.scene.completed",
  );
  const targetEpisode =
    currentRun?.manifest?.script_episode?.episode_id ??
    currentRun?.events?.findLast((e) => e.event_type === "run.completed")
      ?.payload.episode_storyboard?.episode_id ??
    sceneDelivery?.payload.episode_id;
  const deliveredScene =
    sceneDelivery?.payload.episode_id === targetEpisode
      ? sceneDelivery?.payload.scene
      : undefined;
  const deliveryRun = currentRun?.root_run_id;
  const deliveryStatus = currentRun?.state.status;
  useEffect(() => {
    if (!c.denied && typeof targetEpisode === "string" && targetEpisode)
      onEpisodeProgress?.(targetEpisode);
  }, [
    c.denied,
    targetEpisode,
    deliveryRun,
    deliveryStatus,
    deliveredScene,
    c.connection,
    onEpisodeProgress,
  ]);
  const hasDraft = Boolean(
    draftText(c.draft).trim() || c.draft.references.length,
  );
  useSpaceSwitchGuard(() => {
    if (c.phase !== "idle") return false;
    return hasDraft ? "unsent" : true;
  });
  useEffect(() => {
    onSessionTitleChange?.(c.session?.title);
  }, [c.session?.title, onSessionTitleChange]);
  useEffect(() => {
    onLock?.(c.phase !== "idle");
    return () => onLock?.(false);
  }, [c.phase, onLock]);
  const identity = `${options.ownerKey}/${options.projectID}/${options.sessionID ?? options.canvasID ?? "new"}`;
  const hasMessages =
    c.summaries.length > 0 ||
    !!c.timeline?.length ||
    (!!c.outgoing && (!embedded || !!panel || !!options.studioContext));
  const retryHistory = !hasMessages ? c.retryHistory : undefined;
  const standalone = !embedded && !panel;
  const welcome = standalone && !options.sessionID && !hasMessages;
  const canvasStart = !!options.createCanvas;
  const canvasEntry = useCanvasEntryFocus(canvasStart);
  const actionsInSettings =
    standalone ||
    textReference ||
    compactEntry ||
    homeGeneration ||
    canvasStart;
  const authorized = options.enabled && options.writable !== false && !c.denied;
  // Keep unaccepted drafts and submission keys private to the live page.
  const protectDraft = Boolean(
    authorized &&
    options.studioContext &&
    !alternateComposer &&
    (hasDraft || c.phase !== "idle"),
  );
  useEffect(() => {
    if (!protectDraft) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [protectDraft]);
  const canEditDraft =
    authorized && !alternateComposer && !c.active && c.phase === "idle";
  const canPin =
    authorized &&
    !options.scriptEpisode &&
    !options.scriptExcerpt &&
    !options.canvasSelection &&
    !c.canvasDraft?.task &&
    !c.creationFlow?.flow &&
    !options.requiredPackage &&
    c.phase === "idle";
  const choices =
    authorized &&
    !c.skillsLoading &&
    !c.canvasDraft?.task &&
    !c.creationFlow?.flow
      ? c.skills.filter(isVersionedSkill).filter((skill) => skill.enabled)
      : [];
  const method = panelTask?.method;
  const taskMethod =
    canEditDraft &&
    canPin &&
    onBookAssets &&
    !panelTask?.open &&
    method?.enabled &&
    method.builtin_name &&
    isVersionedSkill(method) &&
    method.publication !== "withdrawn" &&
    method.publication !== "superseded" &&
    scriptEpisodes?.episodes.length &&
    options.studioContext &&
    !options.studioContext.source_segment &&
    !c.methodFixed &&
    !c.skillsLoading &&
    !c.skillCatalogError &&
    !c.historyLoading &&
    !c.canvasDraft?.nodes.length &&
    !c.quote &&
    !c.unresolved.length &&
    !waiting
      ? {
          skill: {
            ...method,
            name: "解析剧本资产",
            description:
              "资产拆解 · 先选择分集，核对原文中的角色、场景和道具。",
          },
          open: onBookAssets,
        }
      : undefined;
  const recommendations =
    scriptEpisodes && !c.methodFixed && !c.skillCatalogError
      ? [
          ...(scriptEpisodes.episodes.length > 1 ? [continuitySkill] : []),
          "episode-hook-review",
          "short-drama-assets",
          "short-drama-storyboard",
        ].flatMap((builtin) => {
          const method = choices.find((k) => k.builtin_name === builtin);
          return method?.name ? [method] : [];
        })
      : [];
  if (taskMethod) recommendations.splice(1, 0, taskMethod.skill);
  const [reviewForm, setReviewForm] = useState<string>();
  const reviewTurn = identity + "/" + c.summaries.length;
  const reviewScope =
    !!scriptEpisodes &&
    scriptEpisodes.episodes.length > 1 &&
    recommendations.some(
      (method) =>
        method.builtin_name === continuitySkill &&
        c.settings.skills.some((pin) => isSameSkillVersion(pin, method)),
    );
  const homeEntry = homeGeneration || canvasStart;
  // The home draft belongs to the signed-in creator, space and entry.
  // Resolving that space's independent project must not destroy the live
  // editor, its IME composition or the slash menu. Run state is still scoped
  // by the full project and session identity above.
  const composerIdentity =
    homeEntry && independent && options.onDraftChange
      ? `${options.ownerKey}/home/${canvasStart ? "canvas" : "conversation"}`
      : identity;
  const suggestedSkills =
    !hasMessages &&
    !hasDraft &&
    (homeEntry || panel === "canvas" || options.generationKind)
      ? choices.slice(
          0,
          canvasStart || panel === "canvas" ? 5 : homeGeneration ? 6 : 4,
        )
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
  const openKnowledge = (initial?: ProjectSource) =>
    setKnowledge({ identity, initial });
  const settingsTriggerId = useId();
  const returnFocus = useRef<HTMLElement | null>(null);
  function rememberTrigger(button: HTMLButtonElement) {
    // Project actions in a popover unmount when a dialog takes focus.
    returnFocus.current =
      alternateComposer || actionsInSettings
        ? (document.getElementById(settingsTriggerId) ?? button)
        : button;
  }
  useEffect(() => {
    if (personalMemoryOpen || memory || knowledge) return;
    const trigger = returnFocus.current;
    returnFocus.current = null;
    if (trigger?.isConnected && document.activeElement === document.body)
      trigger.focus({ preventScroll: true });
  }, [personalMemoryOpen, memory, knowledge]);
  const memoryAction =
    authorized && options.projectID && !independent ? (
      <Button
        variant="ghost"
        size="sm"
        data-size="toolbar"
        aria-label="项目记忆"
        title="项目记忆"
        onClick={(event) => {
          rememberTrigger(event.currentTarget);
          openMemory("");
        }}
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
        onClick={(event) => {
          rememberTrigger(event.currentTarget);
          setPersonalMemoryOpen(true);
        }}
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
        onClick={(event) => {
          rememberTrigger(event.currentTarget);
          openKnowledge();
        }}
      >
        项目知识库
      </Button>
    </>
  ) : null;
  const composer = useRef<ConversationComposerHandle>(null);
  // next/dynamic may expose its own imperative handle before the editor mounts.
  // Focus the actual composer once for each explicit request to reopen it.
  const focusedRequest = useRef(0);
  useEffect(() => {
    if (
      !promptFocusRequest ||
      promptFocusRequest === focusedRequest.current ||
      !authorized ||
      !composer.current
    )
      return;
    focusedRequest.current = promptFocusRequest;
    composer.current.focusPrompt();
  }, [promptFocusRequest, authorized]);
  // The running input unmounts while the regular composer is unavailable.
  // Only refocus after this live scene, never over a dialog or another editor.
  useEffect(() => {
    if (!scenePrompt.current) return;
    const sameRun = scenePrompt.current === c.activeRunID;
    if (sameRun && restorePromptAfterScene && c.active && !waiting) return;
    scenePrompt.current = null;
    if (
      sameRun &&
      restorePromptAfterScene &&
      canEditDraft &&
      currentRun?.state.status === "completed" &&
      document.activeElement === document.body
    )
      composer.current?.focusPrompt();
  }, [
    c.activeRunID,
    c.active,
    currentRun,
    waiting,
    restorePromptAfterScene,
    canEditDraft,
  ]);
  const [replacement, setReplacement] = useState<{
    identity: string;
    draft: typeof c.draft;
  } | null>(null);
  function applyDraft(draft: typeof c.draft) {
    if (!canEditDraft || !composer.current) return;
    c.changeDraft(draft);
    composer.current.focusPrompt();
  }
  function reuseDraft(draft: typeof c.draft) {
    if (draftText(c.draft).trim() || c.draft.references.length) {
      setReplacement({ identity, draft });
    } else applyDraft(draft);
  }
  const canReference =
    canPin &&
    !!options.projectID &&
    !c.active &&
    (!alternateComposer || !!directReferenceTarget) &&
    !options.studioContext;
  const reading = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      reading.current?.abort();
      reading.current = null;
    },
    [identity, canReference, directReferenceTarget],
  );

  async function referenceResult(
    assetID: string,
    kind: "image" | "video",
    revision?: number,
  ) {
    const target = alternateComposer ? directReferenceTarget : composer.current;
    if (!canReference || !target) throw new Error("当前对话暂不可编辑");
    if (alternateComposer && creationType === "image" && kind !== "image")
      throw new Error("图片模式仅支持图片参考，请切换到视频或 Agent 模式。");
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
      if (
        request.signal.aborted ||
        (!alternateComposer && target !== composer.current)
      )
        return;
      if (!target.attachReference(mediaBinding(asset, "reference_" + kind)))
        throw new Error("当前对话暂不可编辑");
      target.focusPrompt();
    } catch (cause) {
      if (!request.signal.aborted) throw new Error(resultReferenceError(cause));
    } finally {
      if (reading.current === request) reading.current = null;
    }
  }
  useImperativeHandle(ref, () => ({
    focusPrompt: () => composer.current?.focusPrompt(),
    openSkills: () => composer.current?.openSkills(),
    attachReference: (reference: ReferenceBinding) =>
      authorized && (composer.current?.attachReference(reference) ?? false),
    appendText: (text) => {
      if (!canEditDraft || waiting || c.historyLoading || !text.trim())
        return false;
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
  const reviewPicker = !c.historyLoading &&
    !c.canvasDraft?.nodes.length &&
    !panelTask?.open &&
    canEditDraft &&
    !waiting &&
    !hasDraft &&
    reviewScope &&
    scriptEpisodes &&
    !c.unresolved.length &&
    !c.quote && (
      <ReviewScope
        key={scriptEpisodes.episodes[0]?.id}
        script={scriptEpisodes}
        apply={(text) => {
          setReviewForm(undefined);
          appendConversationDraft(c, text);
          composer.current?.focusPrompt();
        }}
      />
    );
  const studioSkill =
    options.studioContext && panel && c.settings.skills.length === 1
      ? choices.find((skill) =>
          isSameSkillVersion(c.settings.skills[0]!, skill),
        )
      : undefined;
  const retrySkills =
    authorized &&
    !hasMessages &&
    !c.skillsLoading &&
    c.skillCatalogError &&
    !c.methodFixed &&
    (homeEntry || panel === "canvas");
  const skillSuggestions = (retrySkills || suggestedSkills.length > 0) && (
    <EmptyStateSuggestions
      role="group"
      aria-label="推荐技能"
      className={cn(
        "max-w-full",
        panel !== "canvas" && "mt-3",
        homeEntry &&
          "mt-4 [scrollbar-width:none] flex-nowrap justify-center-safe overflow-x-auto overscroll-x-contain [&>button]:shrink-0",
        panel === "canvas" && "w-full max-w-80",
      )}
    >
      {retrySkills && (
        <EmptyStateSuggestion
          disabled={c.active || c.phase !== "idle"}
          onClick={() => c.refreshSkillCatalog()}
        >
          技能加载失败，点击重试
        </EmptyStateSuggestion>
      )}
      {suggestedSkills.map((skill, index) => {
        const selected = c.settings.skills.some((pin) =>
          isSameSkillVersion(pin, skill),
        );
        return (
          <EmptyStateSuggestion
            key={`${skill.skill_id}/${skill.version}`}
            index={index}
            className={cn(
              "max-w-full truncate aria-pressed:bg-accent pointer-coarse:min-h-11",
              (panel === "canvas" || homeEntry) &&
                "h-9 border-foreground/5 bg-foreground/[0.04] py-0 hover:bg-foreground/[0.08] dark:bg-foreground/[0.04] dark:hover:bg-foreground/[0.08]",
              panel === "canvas" && "px-5",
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
            <span aria-hidden>{selected ? "✓ " : "/ "}</span>
            {skill.name || "创作技能"}
          </EmptyStateSuggestion>
        );
      })}
      {homeEntry && choices.length > suggestedSkills.length && (
        <EmptyStateSuggestion
          index={suggestedSkills.length}
          className="h-9 py-0 pointer-coarse:min-h-11"
          disabled={c.active || c.phase !== "idle"}
          onClick={() => composer.current?.openSkills()}
        >
          更多技能
        </EmptyStateSuggestion>
      )}
    </EmptyStateSuggestions>
  );
  const surface = (
    <div
      data-conversation-workspace={standalone || undefined}
      data-conversation-welcome={welcome || undefined}
      data-conversation-reading={
        (standalone &&
          !alternateComposer &&
          !c.timeline?.some((entry) => entry.kind !== "agent")) ||
        undefined
      }
      className={cn(
        "flex min-h-0 min-w-0 flex-col",
        embedded ? hasMessages && "h-[min(80dvh,900px)]" : "flex-1",
      )}
    >
      {c.evidenceSource && readable && (
        <div className="flex items-center gap-2 px-2 text-sm">
          <Typeset as="span">本轮引用 · {c.evidenceSource.title}</Typeset>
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
      {!panelTask?.open && readable && options.studioContext && (
        <StudioProgress
          hasManuscript={!!scriptEpisodes?.episodes.length}
          owner={options.ownerKey}
          pid={options.projectID}
          canvas={
            c.session ? (c.session.canvas_id ?? undefined) : options.canvasID
          }
          active={!!c.active}
        />
      )}
      {readable && knowledge?.identity === identity && (
        <ProjectKnowledgeDialog
          key={identity}
          projectID={options.projectID}
          initial={knowledge.initial}
          scriptEpisodes={scriptEpisodes}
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
      {c.historyLoading && !welcome && hasMessages ? (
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
              href={canvasConversationHref(
                c.session.canvas_id,
                c.session.id,
                c.session.scope_id,
              )}
            >
              打开画布
            </a>
          </Button>
        </div>
      ) : null}
      {(hasMessages || panelTask) && (
        <ConversationThread
          panelTask={panelTask}
          actionRef={actionRef}
          drama={!!options.studioContext}
          conversation={c}
          writable={authorized}
          projectID={options.projectID}
          onUseReply={onUseReply}
          onOpenEpisode={onOpenEpisode}
          scriptEpisodes={readable ? scriptEpisodes : undefined}
          onOpenCanvasScene={onOpenCanvasScene}
          onAdoptResult={onAdoptResult}
          onAdoptText={onAdoptText}
          onReference={canReference ? referenceResult : undefined}
          standalone={standalone}
          panelAttribution={panel === "canvas" && !!options.writable}
          canEditDraft={canEditDraft}
          onReuseDraft={reuseDraft}
          filter={filter}
          onClearFilter={onClearFilter}
          onDirectSettled={onDirectSettled}
          onEditOperation={
            authorized && !c.active && c.phase === "idle"
              ? onEditOperation
              : undefined
          }
          onFocusComposer={() => composer.current?.focusPrompt()}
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
      )}
      {panelTask?.open || hasMessages ? null : (options.studioContext ||
          standalone ||
          panel) &&
        !retryHistory &&
        (c.phase === "submitting" || c.active) ? (
        <div className="mx-auto flex w-full max-w-[var(--conversation-column,100%)] flex-1 items-start py-6">
          <ConversationPending
            label={c.phase === "submitting" ? "正在发送" : "正在读取对话"}
          />
        </div>
      ) : retryHistory ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <ErrorState
            title="无法读取对话"
            detail={c.error || "请重新读取当前会话。"}
            retrying={false}
            onRetry={retryHistory}
          />
        </div>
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
                appendConversationDraft(c, prompt);
              }
            }
            composer.current?.focusPrompt();
          }}
        />
      ) : c.historyLoading ? (
        <div className="mx-auto flex min-h-0 w-full max-w-[var(--conversation-column,100%)] flex-1 items-start overflow-hidden">
          <Typeset as="span" className="sr-only" role="status">
            正在读取对话
          </Typeset>
          <ConversationHistorySkeleton />
        </div>
      ) : !embedded ? (
        options.generationKind && skillSuggestions ? (
          <div className="flex flex-1 items-center justify-center">
            {skillSuggestions}
          </div>
        ) : panel === "canvas" && skillSuggestions ? (
          <EmptyState className="mx-auto min-h-0 flex-1 justify-center-safe gap-5 overflow-y-auto px-2 py-4">
            <EmptyStateGreeting className="font-normal tracking-normal">
              探索更多专业创作模式
            </EmptyStateGreeting>
            {skillSuggestions}
          </EmptyState>
        ) : panel &&
          authorized &&
          panelWelcome &&
          canEditDraft &&
          !c.settings.skills.length &&
          !c.draft.references.length &&
          !c.draft.document.content.some((p) => p.content?.length) &&
          !c.unresolved.length ? (
          <PanelWelcome
            render={panelWelcome}
            onChoose={(prompt, { builtinName, includePrompt }) => {
              // Only use an eligible, pinned package from this entry's catalog.
              // A workspace skill can share the translated display title.
              const skill = choices.find(
                (item) => item.builtin_name === builtinName,
              );
              if (skill)
                c.changeSettings({
                  ...c.settings,
                  skills: selectSkillVersion(c.settings.skills, skill),
                });
              if (
                !skill ||
                (includePrompt &&
                  !(
                    builtinName === continuitySkill &&
                    recommendations.includes(skill)
                  ))
              )
                appendConversationDraft(c, prompt);
              composer.current?.focusPrompt();
            }}
          />
        ) : panel && reviewPicker ? (
          <div className="flex min-h-0 flex-1 flex-col justify-center-safe overflow-y-auto overscroll-contain py-2">
            {reviewPicker}
          </div>
        ) : studioSkill && canEditDraft && panelEmptyMessage !== null ? (
          <EmptyState className="mx-auto min-h-0 max-w-sm flex-1 justify-center-safe gap-2 overflow-y-auto px-4 py-3">
            <EmptyStateGreeting className="animate-none text-lg font-semibold tracking-normal wrap-anywhere">
              {studioSkill.name}
            </EmptyStateGreeting>
            <EmptyDescription className="text-sm leading-6 wrap-anywhere">
              {studioSkill.description}
            </EmptyDescription>
          </EmptyState>
        ) : panel && panelEmptyMessage === null ? (
          <div className="flex-1" />
        ) : panel && authorized ? (
          <EmptyState className="mx-auto min-h-0 flex-1 justify-center-safe overflow-y-auto px-3 py-2">
            <EmptyStateGreeting>
              {panelEmptyMessage ||
                (textReference ? "想拍什么？" : "聊聊你想创作什么。")}
            </EmptyStateGreeting>
            {!panelEmptyMessage && textReference && (
              <EmptyDescription>说说创意，或引用镜头和素材。</EmptyDescription>
            )}
          </EmptyState>
        ) : (
          <div className="flex-1" />
        )
      ) : null}
      {retryHistory ? null : c.phase === "unknown" ||
        c.error ||
        (unresolved && !(options.studioContext && c.active)) ? (
        <div className="mx-auto mb-3 w-full max-w-[var(--conversation-column,100%)] empty:hidden">
          <FeedbackNotice
            inline={Boolean(panel || c.stopping)}
            key={`${identity}/${c.phase === "unknown" ? "unknown" : c.error || c.connection}`}
            message={
              c.phase === "unknown"
                ? "发送结果待确认"
                : c.error || "任务结果待确认"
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
              c.phase === "unknown" || unresolved || c.stopping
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
      ) : c.connection !== "connected" ? (
        <ConnectionState
          className="mx-auto mb-3"
          role="status"
          phase={c.connection === "recovering" ? "reconnecting" : "dropped"}
          onRetry={c.refresh}
        />
      ) : null}
      <div
        {...canvasEntry}
        className="mx-auto w-full max-w-[var(--conversation-column,100%)] shrink-0"
      >
        {!panelTask?.open &&
          canEditDraft &&
          hasDraft &&
          !waiting &&
          !options.scriptEpisode &&
          !options.scriptExcerpt &&
          options.studioContext?.episode_id &&
          scriptEpisodes && (
            <DraftEpisode
              script={scriptEpisodes}
              id={options.studioContext.episode_id}
            />
          )}
        {hasMessages && reviewPicker && (
          <Collapsible
            className="min-w-0 px-3"
            open={reviewForm === reviewTurn}
            onOpenChange={(open) =>
              setReviewForm(open ? reviewTurn : undefined)
            }
          >
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground aria-expanded:[&>svg]:rotate-180"
              >
                调整审稿范围
                <ChevronDown aria-hidden data-icon="inline-end" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="max-h-[32dvh] overflow-y-auto overscroll-contain">
              {reviewPicker}
            </CollapsibleContent>
          </Collapsible>
        )}
        {!panelTask?.open &&
          options.studioContext &&
          hasMessages &&
          canEditDraft &&
          !hasDraft &&
          !waiting &&
          !c.historyLoading &&
          !c.modelCatalogError &&
          !c.quote &&
          !c.canvasDraft?.nodes.length &&
          !c.settings.skills.length &&
          !c.unresolved.length && (
            <EmptyStateSuggestions
              role="group"
              aria-label={recommendations.length ? "推荐技能" : "制作追问"}
              className="mb-1 w-full [scrollbar-width:none] flex-nowrap justify-start gap-1.5 overflow-x-auto overscroll-x-contain px-1.5 py-1"
            >
              {recommendations.length
                ? recommendations.map((skill) => (
                    <EmptyStateSuggestion
                      key={skill.skill_id}
                      title={skill.description}
                      className="h-auto min-h-8 max-w-full shrink-0 animate-none rounded-lg border-0 bg-muted px-2.5 py-1.5 shadow-none transition-colors hover:translate-y-0 hover:bg-accent motion-safe:active:scale-100 pointer-coarse:min-h-11"
                      onClick={() => {
                        if (skill === taskMethod?.skill)
                          return taskMethod.open();
                        if (skill.builtin_name === continuitySkill)
                          setReviewForm(reviewTurn);
                        c.changeSettings({
                          ...c.settings,
                          skills: selectSkillVersion(c.settings.skills, skill),
                        });
                        composer.current?.focusPrompt();
                      }}
                    >
                      <Typeset as="span" className="truncate">
                        {skill.name}
                      </Typeset>
                    </EmptyStateSuggestion>
                  ))
                : productionPrompts.map(([label, prompt, action]) => {
                    const open =
                      action === "bookAssets" ? onBookAssets : undefined;
                    return (
                      <EmptyStateSuggestion
                        key={label}
                        className="min-h-8 animate-none px-1 py-1.5 text-xs whitespace-nowrap text-muted-foreground transition-colors duration-150 hover:translate-y-0 hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring"
                        onClick={() => {
                          if (open) return open();
                          appendConversationDraft(c, prompt);
                          composer.current?.focusPrompt();
                        }}
                      >
                        {label}
                      </EmptyStateSuggestion>
                    );
                  })}
            </EmptyStateSuggestions>
          )}
        {c.modelCatalogError && !alternateComposer && (
          <FieldSet
            className="mb-2"
            disabled={c.phase !== "idle" || c.checkingSubmission}
          >
            <ErrorState
              title="无法读取对话模型"
              detail={c.modelCatalogError}
              retrying={c.modelCatalogLoading}
              onRetry={c.retryModelCatalog}
            />
          </FieldSet>
        )}
        {options.writable === false ? (
          <FieldDescription className="px-4 pb-4">
            {panel ? "当前画布为只读。" : "当前空间为只读。"}
            {projectActions}
          </FieldDescription>
        ) : (
          (alternateComposer?.(projectActions, settingsTriggerId) ?? (
            <RunInputComposer
              key={composerIdentity}
              enabled={authorized && !waiting}
              onRestore={() => composer.current?.focusPrompt()}
              conversation={c}
              projectID={options.projectID}
            >
              {waiting && authorized && hasMessages ? (
                <div
                  role="group"
                  aria-label="本轮操作"
                  className="@container/composer flex flex-wrap items-center justify-end gap-3 py-2"
                >
                  <ContextRing run={currentRun} />
                  <Button
                    variant="outline"
                    className="max-md:min-h-11 pointer-coarse:min-h-11"
                    onClick={() => {
                      const card = actionRef.current;
                      if (!card) return;
                      card.scrollIntoView({ block: "nearest" });
                      (
                        card.querySelector<HTMLTextAreaElement>(
                          "textarea:enabled",
                        ) ?? card
                      ).focus({ preventScroll: true });
                    }}
                  >
                    {question ? "查看请求" : "查看方案"}
                  </Button>
                  <ComposerSend
                    streaming
                    idle={false}
                    disabled={c.stopping}
                    aria-label={c.stopping ? "正在停止" : "停止"}
                    onClick={() => void c.stop()}
                  />
                </div>
              ) : (
                <ConversationComposer
                  preparingScope={preparingScope}
                  drama={!!options.studioContext}
                  taskMethod={taskMethod}
                  scriptEpisodes={
                    canPin &&
                    !options.studioContext?.source_segment &&
                    !options.characterSheet
                      ? scriptEpisodes
                      : undefined
                  }
                  recoveryInNotice={Boolean(panel && !retryHistory)}
                  key={composerIdentity}
                  ref={composer}
                  initialSkillsOpen={initialSkillsOpen}
                  initialPreferencesOpen={initialPreferencesOpen}
                  conversation={c}
                  contextKey={composerIdentity}
                  projectID={options.projectID}
                  authorized={authorized}
                  onChooseProject={onChooseProject}
                  headerActions={
                    <>
                      {headerActions}
                      {!actionsInSettings && projectActions}
                    </>
                  }
                  projectControl={projectControl}
                  settingsTriggerId={settingsTriggerId}
                  projectSetting={
                    <>
                      {projectSetting}
                      {actionsInSettings && projectActions && (
                        <div className="flex flex-wrap items-center justify-start gap-1 border-t pt-2">
                          {projectActions}
                        </div>
                      )}
                    </>
                  }
                  standalone={standalone}
                  compactEntry={canvasStart ? "landing" : compactEntry}
                  panel={panel}
                  homeGeneration={homeGeneration || standalone}
                  textReference={textReference}
                />
              )}
            </RunInputComposer>
          ))
        )}
        {!hasMessages && homeEntry && panel !== "canvas" && skillSuggestions}
      </div>
      {replacement?.identity === identity && canEditDraft && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setReplacement(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>替换当前草稿？</AlertDialogTitle>
              <AlertDialogDescription>
                将用这次生成的提示词和参考替换未发送的内容。你可以编辑后再发送。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>保留草稿</AlertDialogCancel>
              <AlertDialogAction onClick={() => applyDraft(replacement.draft)}>
                替换草稿
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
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
  const referenceAdvice =
    canReference &&
    !alternateComposer &&
    c.model &&
    !c.modelCatalogLoading &&
    !c.modelCatalogError
      ? planningMediaAdvice(c.draft.references, c.model, c.models, c.autoMode)
      : undefined;
  return (
    <ThreadReceipts
      key={composerIdentity}
      projectID={options.projectID}
      advice={referenceAdvice}
    >
      <RunInputWithdrawals
        conversation={c}
        projectID={options.projectID}
        enabled={authorized && !waiting && !alternateComposer}
      >
        {surface}
      </RunInputWithdrawals>
    </ThreadReceipts>
  );
}
