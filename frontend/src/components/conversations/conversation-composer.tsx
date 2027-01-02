"use client";

import { Typeset } from "@/components/ui/typeset";
import { useIsMobile } from "@/hooks/use-mobile";
import { QuoteReply } from "@/components/ui/assistant-ui/elements/quote-reply";
import { Badge } from "@/components/ui/badge";
import {
  ComposerBar,
  ComposerToolbar,
  ComposerActions,
  ComposerSend,
} from "@/components/ui/assistant-ui/elements/composer";
import type { ConversationController } from "./use-conversation";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  AtSign,
  Box,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  X,
  RefreshCw,
} from "lucide-react";
import { cn } from "cn";
import { ReplyQuote } from "./conversation-reply";
import { ContextRing } from "./context-ring";
import { CanvasReferenceChips } from "./canvas-reference-chips";
import {
  PromptEditor,
  PromptShortcutButton,
} from "@/components/generation/prompt-editor";
import {
  emptyPromptDraft,
  referenceLabel,
  type PromptDocument,
  type ReferenceBinding,
} from "@/components/generation/prompt-document";
import type { ComposerSession } from "@/components/generation/composer-session";
import { canonical } from "@/components/generation/draft-save";
import { ReferenceControls } from "@/components/generation/reference-controls";
import { ReferenceStack } from "@/components/generation/reference-stack";
import {
  GenerationCredits,
  useGenerationCredits,
} from "@/components/generation/generation-credits";
import { ModelPicker } from "@/components/generation/model-picker";
import { modelPickerLabel } from "@/components/generation/model-picker-label";
import {
  planningCapability,
  planningReferences,
} from "@/components/generation/planning-references";
import { ComposerToolbarButton } from "@/components/generation/composer-toolbar";
import {
  ConversationSkillPicker,
  skillOptionKey,
  type CatalogSkill,
} from "./conversation-skill-picker";
import { FlowEditor } from "./creation-flow-editor";
import { episodeTextOptions, type StudioEpisodes } from "./studio-episodes";
import { matchSkills } from "./skill-search";
import { prepareCanvasMentions } from "./canvas-mentions";
import { SkillPublisher } from "./skill-publisher";
import { ConversationMediaSettings } from "./conversation-media-settings";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  PopoverTitle,
} from "@/components/ui/popover";
import {
  draftText,
  isSameSkillVersion,
  isVersionedSkill,
  runFailure,
  selectSkillVersion,
} from "./conversation-state";

export type DraftTextReference = (
  text: string,
) => { key: string; label: string } | undefined;

export function paragraphTextReference(
  paragraph: PromptDocument["content"][number],
  reference?: DraftTextReference,
) {
  const inline = paragraph.content?.[0];
  if (paragraph.content?.length === 1 && inline?.type === "text")
    return reference?.(inline.text);
}

export type ConversationComposerHandle = {
  focusPrompt: () => void;
  openSkills: () => void;
  attachReference: (reference: ReferenceBinding) => boolean;
};

export function ConversationComposer({
  ref,
  conversation: c,
  contextKey,
  projectID,
  authorized,
  preparingScope = false,
  onChooseProject,
  headerActions,
  projectControl,
  projectSetting,
  settingsTriggerId,
  compactEntry = false,
  panel = false,
  recoveryInNotice = false,
  initialSkillsOpen = false,
  initialPreferencesOpen = false,
  homeGeneration = false,
  standalone = false,
  drama = false,
  scriptEpisodes,
  taskMethod,
  textReference,
}: {
  ref?: Ref<ConversationComposerHandle>;
  conversation: ConversationController;
  contextKey: string;
  projectID: string;
  authorized: boolean;
  preparingScope?: boolean;
  onChooseProject: () => void;
  headerActions?: ReactNode;
  projectControl?: ReactNode;
  projectSetting?: ReactNode;
  settingsTriggerId?: string;
  compactEntry?: boolean | "landing";
  panel?: boolean | "canvas";
  recoveryInNotice?: boolean;
  initialSkillsOpen?: boolean;
  initialPreferencesOpen?: boolean;
  homeGeneration?: boolean;
  standalone?: boolean;
  drama?: boolean;
  scriptEpisodes?: StudioEpisodes;
  taskMethod?: { skill: CatalogSkill; open: () => void };
  textReference?: DraftTextReference;
}) {
  const [session, setSession] = useState<ComposerSession | null>(null);
  const [skillSearch, setSkillSearch] = useState("");
  const [skillsOpen, setSkillsOpen] = useState(initialSkillsOpen);
  const [publisher, setPublisher] = useState<string>();
  const [flowEditor, setFlowEditor] = useState<string>();
  const anchor = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<Element | null>(null);
  const [highlight, setHighlight] = useState("");
  const [previewSide, setPreviewSide] = useState<"left" | "right">();
  const skillCommandStart = useRef<number | null>(null);
  const [inlineSearch, setInlineSearch] = useState(false);
  const skills = c.skills.filter(isVersionedSkill);
  // A project action needs its own scope and receipt. It must never become
  // a pin on a free-form chat message or replace an existing selection.
  const methods = taskMethod
    ? [
        ...skills.filter(
          (skill) => !isSameSkillVersion(skill, taskMethod.skill),
        ),
        taskMethod.skill,
      ]
    : skills;
  const matchingSkills = matchSkills(methods, skillSearch);
  const selectableSkills = matchingSkills.filter(
    (skill) =>
      skill.enabled ||
      c.settings.skills.some((pin) => isSameSkillVersion(pin, skill)),
  );
  const activeSkill =
    selectableSkills.find((skill) => skillOptionKey(skill) === highlight) ??
    selectableSkills[0];
  const [replicaID] = useState(() => crypto.randomUUID());
  const echoed =
    (standalone || panel || drama) &&
    c.phase === "submitting" &&
    !textReference &&
    !c.draft.references.length &&
    !!c.outgoing &&
    c.outgoing.text === draftText(c.draft).trim();
  const { editorDraft, textReferences } = useMemo(() => {
    const textReferences: {
      paragraph: PromptDocument["content"][number];
      key: string;
      label: string;
    }[] = [];
    // The controller keeps the submitted draft until admission. Only clear
    // its visible editor copy, so a rejected request can restore it in place.
    if (echoed) return { editorDraft: emptyPromptDraft(), textReferences };
    if (!textReference) return { editorDraft: c.draft, textReferences };
    const content = c.draft.document.content.filter((paragraph) => {
      const entry = paragraphTextReference(paragraph, textReference);
      if (!entry) return true;
      textReferences.push({ ...entry, paragraph });
      return false;
    });
    return {
      editorDraft: {
        ...c.draft,
        document: {
          ...c.draft.document,
          content: content.length ? content : [{ type: "paragraph" as const }],
        },
      },
      textReferences,
    };
  }, [c.draft, textReference, echoed]);
  const [initial] = useState(() => structuredClone(editorDraft));
  const last = useRef(canonical(initial));
  const hintID = useId();
  const refreshSkillCatalog = c.refreshSkillCatalog;
  useImperativeHandle(
    ref,
    () => ({
      focusPrompt() {
        if (!session) pendingFocus.current = document.activeElement;
        if (session && !session.editor.isDestroyed)
          session.editor.commands.focus();
      },
      attachReference(reference) {
        return session?.insertReference(reference, false) ?? false;
      },
      openSkills() {
        setSkillsOpen(true);
        refreshSkillCatalog(true);
      },
    }),
    [session, refreshSkillCatalog],
  );
  useEffect(() => {
    if (!session || !pendingFocus.current) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (
      target === document.activeElement &&
      !session.editor.isDestroyed &&
      !anchor.current?.closest("[hidden]")
    )
      session.editor.commands.focus();
  }, [session]);
  useEffect(() => {
    if (
      !session ||
      session.editor.isDestroyed ||
      canonical(session.snapshot().draft) === canonical(editorDraft)
    )
      return;
    last.current = canonical(editorDraft);
    session.adoptDraft(editorDraft);
  }, [session, editorDraft]);
  const unknown = c.phase === "unknown",
    submitting = c.phase === "submitting";
  const needsRecovery = unknown && !c.active;
  const promptText = draftText(c.draft).trim();
  const skillPending = inlineSearch && skillsOpen;
  const shortcutOnly = skillPending || promptText === "@" || promptText === "/";
  // The selection is attached on send. It is not in the estimate payload.
  const hasDraftInput = !!promptText || c.draft.references.length > 0;
  const hasInput = hasDraftInput || !!c.canvasDraft?.nodes.length;
  function resetSkillMenu() {
    skillCommandStart.current = null;
    setInlineSearch(false);
    setSkillSearch("");
    setHighlight("");
    setSkillsOpen(false);
  }
  function openSkillShortcut() {
    if (!session || session.editor.isDestroyed) return;
    const { empty, from } = session.editor.state.selection;
    if (empty) {
      skillCommandStart.current = from;
      session.editor.chain().focus().insertContent("/").run();
      setInlineSearch(true);
    }
    setSkillSearch("");
    setHighlight("");
    setSkillsOpen(true);
    c.refreshSkillCatalog(true);
  }
  function selectMethod(skill: CatalogSkill) {
    const selected = c.settings.skills.some((pin) =>
      isSameSkillVersion(pin, skill),
    );
    if (c.skillsLoading || (!skill.enabled && !selected)) return;
    if (skillCommandStart.current !== null && session) {
      const from = skillCommandStart.current;
      const to = session.editor.state.selection.from;
      if (
        to >= from &&
        session.editor.state.doc.textBetween(from, to) === "/" + skillSearch
      )
        session.editor.commands.deleteRange({ from, to });
    }
    if (skill === taskMethod?.skill) {
      resetSkillMenu();
      taskMethod.open();
      return;
    }
    c.changeSettings({
      ...c.settings,
      skills: selected
        ? c.settings.skills.filter((pin) => pin.skill_id !== skill.skill_id)
        : selectSkillVersion(c.settings.skills, skill),
    });
    resetSkillMenu();
  }
  function navigateSkills(event: KeyboardEvent) {
    if (
      !skillsOpen ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    if (!["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key))
      return;
    if (event.key === "Enter" && event.target instanceof HTMLButtonElement)
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return resetSkillMenu();
    if (!activeSkill) return;
    if (event.key === "Enter") return selectMethod(activeSkill);
    const offset = event.key === "ArrowDown" ? 1 : -1;
    setHighlight(
      skillOptionKey(
        selectableSkills[
          (selectableSkills.indexOf(activeSkill) +
            offset +
            selectableSkills.length) %
            selectableSkills.length
        ],
      ),
    );
  }
  function mention() {
    session?.openReferenceMenu();
  }
  const label = c.active
    ? c.stopping
      ? "正在停止"
      : "停止"
    : unknown
      ? c.canRetrySubmission
        ? "重试发送"
        : "查看状态"
      : submitting
        ? "正在发送"
        : "发送";
  const disabled = c.active
    ? c.stopping || submitting
    : unknown
      ? submitting
      : authorized
        ? !c.canSend || skillPending
        : preparingScope || !hasInput || shortcutOnly;
  const canvasStart = compactEntry === "landing";
  const canvasComposer = panel === "canvas" || canvasStart;
  // The editor schema is fixed on mount. Studio history can load before the
  // canvas connects. Picking and sending references still require live data.
  const supportsCanvasReferences =
    drama || canvasComposer || !!c.canvasMentions;
  const homeEntry = homeGeneration && !standalone;
  const modelVersion = c.model?.current_version?.id ?? null;
  const removalRef = useRef<((id: string) => void) | null>(null);
  const referenceIssue =
    c.referenceProblem ??
    planningReferences(c.draft.references).problem(c.model);
  const { alternative, referenceID } =
    !c.modelCatalogError &&
    !c.historyLoading &&
    !c.checkingSubmission &&
    !c.denied &&
    !c.canvasMentionError
      ? (c.referenceProblem ?? {})
      : {};
  // The text estimator accepts resolved labels, never editor atoms or the
  // pinned canvas contents. Keep references and undo history in the editor.
  const estimateInput = useMemo(() => {
    const { input, error } = prepareCanvasMentions(c.draft, c.canvasMentions);
    return { draft: { ...input, mode: "text_to_text", modelVersion }, error };
  }, [c.draft, c.canvasMentions, modelVersion]);
  const showEstimate = Boolean(
    authorized &&
    projectID &&
    modelVersion &&
    !drama &&
    c.phase === "idle" &&
    !c.active &&
    !referenceIssue &&
    !estimateInput.error &&
    !c.canvasMentionError &&
    !c.modelCatalogLoading &&
    hasDraftInput &&
    !shortcutOnly,
  );
  const creditPreview = useGenerationCredits({
    projectID,
    draft: estimateInput.draft,
    enabled: showEstimate,
    regenerate: true,
  });
  const showBlockedReason = Boolean(
    c.canvasMentionError ||
    (authorized &&
      hasInput &&
      !shortcutOnly &&
      disabled &&
      !c.active &&
      !c.modelCatalogLoading &&
      c.phase === "idle" &&
      c.sendReason),
  );
  const inlineReferences = Boolean(compactEntry || textReference);
  const actionsAtEnd = !inlineReferences || !!panel || canvasStart;

  const inlineSkills =
    (canvasComposer || drama) && c.settings.skills.length > 0;
  function removeSkill(id: string) {
    c.changeSettings({
      ...c.settings,
      skills: c.settings.skills.filter((item) => item.skill_id !== id),
    });
    session?.editor.commands.focus();
  }
  const selectedSkills = c.settings.skills.length > 0 && (
    <span
      role="group"
      aria-label="已选技能"
      className={
        inlineSkills ? "canvas-inline-skills" : "mb-2 flex flex-wrap gap-1.5"
      }
    >
      {c.settings.skills.map((pin) => {
        const skill = skills.find((item) => isSameSkillVersion(pin, item));
        const title = skill?.name || pin.builtin_name || "已选技能";
        return c.methodFixed ? (
          <Badge
            key={pin.skill_id}
            variant="secondary"
            title={title}
            className="h-7 max-w-full"
          >
            <WandSparkles aria-hidden data-icon="inline-start" />
            <Typeset as="span" className="truncate">
              {title}
            </Typeset>
          </Badge>
        ) : (
          <Button
            key={pin.skill_id}
            type="button"
            variant="secondary"
            size="xs"
            className="max-w-full rounded-full max-md:min-h-11 pointer-coarse:min-h-11"
            disabled={c.phase !== "idle"}
            title={skill ? `${skill.name} · ${skill.version}` : title}
            aria-label={`移除技能 ${title}`}
            onClick={() => removeSkill(pin.skill_id)}
          >
            <WandSparkles aria-hidden data-icon="inline-start" />
            <Typeset as="span" className="truncate">
              {title}
            </Typeset>
            <X aria-hidden data-icon="inline-end" />
          </Button>
        );
      })}
    </span>
  );
  const latest = (c.activeRunID ? c.runMap?.[c.activeRunID] : c.runs?.at(-1))
    ?.snapshot;
  const unsentModel =
    drama &&
    latest &&
    !latest.history_incomplete &&
    runFailure(latest)?.code === "provider_pre_send_failed" &&
    latest.manifest?.asset_delivery !== "library"
      ? latest.manifest?.model_key
      : undefined;
  const modelPicker = (
    <ModelPicker
      compact
      compactRows
      inline={drama}
      label="对话模型"
      describe={(model) =>
        unsentModel && model.key === unsentModel
          ? "上次请求未发出 · " + planningCapability(model)
          : planningCapability(model)
      }
      triggerClassName={compactEntry ? "conversation-model-trigger" : undefined}
      unavailableLabel={
        c.modelCatalogLoading
          ? "正在读取模型…"
          : c.modelCatalogError
            ? "模型目录不可用"
            : compactEntry
              ? "不可用"
              : undefined
      }
      models={c.models}
      value={c.model?.current_version?.id}
      autoMode={
        canvasComposer
          ? {
              active: c.autoMode,
              onSelect: () =>
                c.changeSettings({ ...c.settings, modelKey: null }),
            }
          : undefined
      }
      disabled={
        c.denied ||
        c.historyLoading ||
        c.modelCatalogLoading ||
        c.checkingSubmission ||
        Boolean(c.modelCatalogError)
      }
      onChooseProject={authorized ? undefined : onChooseProject}
      onSelect={(model) =>
        c.changeSettings({ ...c.settings, modelKey: model.key })
      }
    />
  );
  const preferencesLabel = drama ? "模型与偏好" : "创作设置";
  const preferences = (
    <Popover defaultOpen={initialPreferencesOpen}>
      {panel === "canvas" && <PopoverAnchor virtualRef={anchor} />}
      <PopoverTrigger asChild>
        <ComposerToolbarButton
          id={settingsTriggerId}
          type="button"
          variant="ghost"
          size="sm"
          aria-label={preferencesLabel}
          data-drama-tool={drama || undefined}
        >
          {drama ? (
            <Box aria-hidden="true" />
          ) : (
            <SlidersHorizontal aria-hidden="true" />
          )}
          <span
            className={cn(
              !drama && "max-sm:sr-only",
              !drama && (textReference || panel) && "sr-only",
            )}
          >
            {drama ? "模型" : "创作设置"}
          </span>
        </ComposerToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side={homeEntry || canvasStart ? "bottom" : "top"}
        collisionPadding={8}
        aria-label={preferencesLabel}
        data-canvas-no-zoom=""
        data-canvas-shortcuts-ignore=""
        className={cn(
          "@container max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) scrollbar-thin overflow-y-auto overscroll-contain rounded-2xl",
          panel === "canvas"
            ? "w-[min(38rem,var(--radix-popover-trigger-width))]"
            : "w-[38rem]",
        )}
      >
        <PopoverTitle className="sr-only">{preferencesLabel}</PopoverTitle>
        <ConversationMediaSettings
          chatModel={drama ? modelPicker : undefined}
          projectID={projectID}
          authorized={authorized && !c.denied}
          disabled={c.phase !== "idle"}
          value={c.settings.mediaPreferences ?? {}}
          onChange={(mediaPreferences) =>
            c.changeSettings({ ...c.settings, mediaPreferences })
          }
        />
        {projectSetting}
      </PopoverContent>
    </Popover>
  );
  const referenceControls = session ? (
    <ReferenceControls
      planningIssue={referenceIssue?.reason}
      textMentions={
        scriptEpisodes
          ? (query) => ({
              heading: query ? "剧本正文" : "剧本正文 · 输入集号或标题查找",
              items: episodeTextOptions(scriptEpisodes, query),
              ...(!query && scriptEpisodes.episodes.length > 1
                ? {
                    more: {
                      label: `全部 ${scriptEpisodes.episodes.length} 集`,
                      items: () => episodeTextOptions(scriptEpisodes, "", true),
                    },
                  }
                : {}),
            })
          : undefined
      }
      removalRef={removalRef}
      session={session}
      draft={c.draft}
      projectID={projectID}
      model={c.referenceModel ?? c.model}
      canvasMentions={c.canvasMentions}
      extraCanvasNodes={c.canvasDraft?.nodes}
      compact
      planning
      home
      inline={inlineReferences}
      allowDocuments
      authorized={authorized && !c.denied}
      onChooseProject={authorized ? undefined : onChooseProject}
    />
  ) : (
    <ReferenceStack
      entries={[]}
      inline={inlineReferences}
      onAdd={onChooseProject}
      onSelect={() => {}}
      onRemove={() => {}}
    />
  );
  const mobile = useIsMobile();
  const inlineModel = homeEntry && !mobile;
  const sideTools =
    mobile &&
    !drama &&
    (panel === "canvas" || ((standalone || homeEntry) && !inlineReferences));
  const mentionAction = actionsAtEnd && (
    <ComposerToolbarButton
      type="button"
      variant="ghost"
      size="icon"
      aria-label={
        scriptEpisodes
          ? "引用分集或素材"
          : c.canvasMentions
            ? "引用画布节点、主体或素材"
            : drama
              ? "引用素材"
              : "添加主体或素材引用"
      }
      disabled={!session}
      onClick={mention}
    >
      <AtSign aria-hidden="true" />
    </ComposerToolbarButton>
  );
  const usage = (
    <ContextRing
      run={latest}
      previous={
        latest && latest.state.status !== "completed"
          ? c.runs?.findLast(
              ({ snapshot }) =>
                snapshot.session_id === latest.session_id &&
                snapshot.state.status === "completed" &&
                snapshot.state.execution_revision <
                  latest.state.execution_revision,
            )?.snapshot
          : undefined
      }
    />
  );
  const estimate = showEstimate && (
    <span title="仅估算本次文本输入与回复，工具调用另计">
      <GenerationCredits preview={creditPreview} />
    </span>
  );
  return (
    <>
      <ComposerBar
        role="group"
        ref={anchor}
        className="conversation-composer @container/composer relative min-w-0 text-left"
        data-storyboard-input={!!textReference || undefined}
        data-studio-prompt={drama || undefined}
        data-compact-entry={compactEntry || undefined}
        data-has-input={
          (canvasStart &&
            (hasInput ||
              inlineSkills ||
              unknown ||
              submitting ||
              c.active ||
              !!c.quote)) ||
          undefined
        }
        aria-label="创作输入"
      >
        {c.quote || c.quotePending ? (
          <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/60 px-2 text-sm">
            <QuoteReply
              aria-label="引用回复"
              className={cn(
                "flex-1",
                c.quote?.ref.shot ? "line-clamp-2" : "line-clamp-1",
              )}
            >
              {c.quotePending ? (
                <Typeset as="span" role="status">
                  正在读取引用…
                </Typeset>
              ) : (
                c.quote && (
                  <ReplyQuote
                    text={c.quote.text}
                    shot={c.quote.ref.shot}
                    round={c.quote.round}
                  />
                )
              )}
            </QuoteReply>
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0 max-md:size-11"
              aria-label="移除引用"
              onClick={() => {
                c.clearQuote();
                session?.editor.commands.focus();
              }}
            >
              <X />
            </Button>
          </div>
        ) : null}
        {c.creationFlow?.flow && (
          <div className="mb-2 flex min-w-0 items-center gap-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-w-0"
              onClick={() => setFlowEditor(contextKey)}
              disabled={!c.canStartSubmission}
            >
              <Typeset as="span" className="truncate">
                创作流程 · {c.creationFlow.flow.nodes.length} 步
              </Typeset>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="移除创作流程"
              disabled={!c.canStartSubmission}
              onClick={c.creationFlow.clear}
            >
              <X />
            </Button>
          </div>
        )}
        {!inlineSkills && selectedSkills}
        {session && (!!c.canvasDraft?.nodes.length || inlineSkills) && (
          <CanvasReferenceChips
            editor={session.editor}
            references={c.canvasDraft}
            disabled={c.phase !== "idle"}
            onRemoveSkill={
              inlineSkills && !c.methodFixed
                ? () => removeSkill(c.settings.skills.at(-1)!.skill_id)
                : undefined
            }
          >
            {inlineSkills && selectedSkills}
          </CanvasReferenceChips>
        )}
        {textReferences.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2" aria-label="镜头引用">
            {textReferences.map(({ key, label, paragraph }) => (
              <Button
                key={key}
                type="button"
                variant="secondary"
                size="sm"
                className="max-lg:h-11"
                aria-label={`移除 ${label}`}
                onClick={() => {
                  const content = c.draft.document.content.filter(
                    (item) => item !== paragraph,
                  );
                  c.changeDraft({
                    ...c.draft,
                    document: {
                      ...c.draft.document,
                      content: content.length
                        ? content
                        : [{ type: "paragraph" }],
                    },
                  });
                  session?.editor.commands.focus();
                }}
              >
                {label}
                <X data-icon="inline-end" />
              </Button>
            ))}
          </div>
        )}
        <div
          data-slot="conversation-reference-input"
          className="flex min-w-0 items-start gap-3"
        >
          {!inlineReferences && referenceControls}
          <div
            data-slot="conversation-prompt"
            className={cn(
              "min-w-0 flex-1 overflow-y-auto",
              textReference
                ? "max-h-60 min-h-12"
                : "max-h-[22.5rem] min-h-(--creation-prompt-min-height)",
            )}
            onKeyDownCapture={navigateSkills}
          >
            <PromptEditor
              label="对话创作输入"
              canvasNodeMentions={supportsCanvasReferences}
              contextKey={contextKey}
              replicaId={replicaID}
              draft={initial}
              placeholder={
                c.methodFixed || textReference
                  ? "输入想法，或用 @ 引用素材"
                  : !panel && compactEntry && !canvasComposer
                    ? "输入想法、剧本或上传参考"
                    : "输入想法，/ 选技能，@ 引用素材"
              }
              placeholderContent={
                sideTools && !canvasComposer ? (
                  "输入想法或剧本"
                ) : c.methodFixed ? (
                  "输入想法，或用 @ 引用素材"
                ) : !drama &&
                  inlineReferences &&
                  compactEntry !== "landing" &&
                  !panel ? undefined : (
                  <>
                    输入想法{" "}
                    <span className="inline-block whitespace-nowrap">
                      <PromptShortcutButton
                        aria-label="使用技能快捷入口"
                        onClick={openSkillShortcut}
                      >
                        {"/"}
                      </PromptShortcutButton>{" "}
                      选技能
                    </span>{" "}
                    <span className="inline-block whitespace-nowrap">
                      <PromptShortcutButton
                        aria-label={
                          drama
                            ? "引用素材快捷入口"
                            : c.canvasMentions
                              ? "引用画布节点、主体或素材"
                              : "添加主体快捷入口"
                        }
                        disabled={!session}
                        onClick={mention}
                      >
                        {"@"}
                      </PromptShortcutButton>{" "}
                      {scriptEpisodes
                        ? "引用分集或素材"
                        : c.canvasMentions
                          ? "引用节点或素材"
                          : "引用素材"}
                    </span>
                  </>
                )
              }
              className={cn(
                textReference
                  ? "min-h-12"
                  : "min-h-(--creation-prompt-min-height)",
              )}
              onSkillShortcut={c.methodFixed ? undefined : openSkillShortcut}
              onReady={setSession}
              onChange={(snapshot, transaction) => {
                if (skillCommandStart.current !== null && transaction) {
                  const { $from, empty } = transaction.selection;
                  const start = skillCommandStart.current;
                  const prefix =
                    empty && start >= $from.start() && start < $from.pos
                      ? transaction.doc.textBetween(
                          start,
                          $from.pos,
                          "\n",
                          "\ufffc",
                        )
                      : "";
                  if (/^\/[^\s/\ufffc]*$/u.test(prefix))
                    setSkillSearch(prefix.slice(1));
                  else resetSkillMenu();
                }
                const value = canonical(snapshot.draft);
                if (last.current === value) return;
                last.current = value;
                c.changeDraft(
                  textReferences.length
                    ? {
                        ...snapshot.draft,
                        document: {
                          ...snapshot.draft.document,
                          content: [
                            ...textReferences.map((item) => item.paragraph),
                            ...snapshot.draft.document.content,
                          ],
                        },
                      }
                    : snapshot.draft,
                );
              }}
              onRequestSubmit={() => {
                if (skillPending || preparingScope) return;
                if (!authorized && !disabled && (canvasStart || homeEntry))
                  onChooseProject();
                else if (c.canSend) void c.send();
              }}
            />
          </div>
          {sideTools && (
            <div
              className="flex shrink-0 flex-col items-end"
              data-conversation-side-tools=""
            >
              {mentionAction}
              {estimate}
              {usage}
            </div>
          )}
        </div>
        <ComposerToolbar
          className={drama ? "flex-nowrap" : undefined}
          aria-label="对话创作工具"
          role="group"
        >
          <div className={homeEntry ? "creation-option-tools" : "contents"}>
            {inlineReferences && referenceControls}
            {!drama && !actionsAtEnd && modelPicker}
            {headerActions ?? (
              <span className="flex h-(--toolbar-control-size) items-center gap-1.5 rounded-lg bg-accent/60 px-2.5 text-sm font-medium text-foreground">
                <Sparkles
                  aria-hidden="true"
                  className="size-(--ui-icon-size)"
                />
                Agent 模式
              </span>
            )}
            {!homeGeneration && projectControl}
            {!drama && preferences}
            {!c.methodFixed && (
              <Popover
                open={skillsOpen}
                onOpenChange={(open) => {
                  if (open) {
                    setSkillsOpen(true);
                    c.refreshSkillCatalog(true);
                  } else resetSkillMenu();
                }}
              >
                <PopoverAnchor virtualRef={anchor} />
                <PopoverTrigger asChild>
                  <ComposerToolbarButton
                    type="button"
                    variant="ghost"
                    aria-label="使用技能"
                    data-drama-tool={drama || undefined}
                    size="sm"
                  >
                    <WandSparkles aria-hidden="true" />
                    <span
                      className={
                        drama ? undefined : panel ? "sr-only" : "max-sm:sr-only"
                      }
                    >
                      技能
                      {c.settings.skills.length
                        ? ` ${c.settings.skills.length}`
                        : ""}
                    </span>
                  </ComposerToolbarButton>
                </PopoverTrigger>
                <PopoverContent
                  side="top"
                  align="start"
                  sideOffset={4}
                  collisionPadding={10}
                  aria-label="选择创作技能"
                  className="relative z-[80] w-[min(var(--radix-popover-trigger-width),23rem,calc(100vw-1.5rem))] gap-0 rounded-xl p-1.5"
                  onOpenAutoFocus={(event) => {
                    const rect = anchor.current?.getBoundingClientRect();
                    setPreviewSide(
                      rect &&
                        (rect.left >= 276
                          ? "left"
                          : window.innerWidth - rect.right >= 276
                            ? "right"
                            : undefined),
                    );
                    if (skillCommandStart.current !== null)
                      event.preventDefault();
                  }}
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    if (session && !session.editor.isDestroyed)
                      session.editor.commands.focus();
                  }}
                  onInteractOutside={(event) => {
                    if (
                      skillCommandStart.current !== null &&
                      session?.editor.view.dom.contains(event.target as Node)
                    )
                      event.preventDefault();
                  }}
                  onKeyDownCapture={navigateSkills}
                >
                  <ConversationSkillPicker
                    skills={matchingSkills}
                    selected={c.settings.skills}
                    active={activeSkill}
                    onHighlight={(skill) => setHighlight(skillOptionKey(skill))}
                    onSelect={selectMethod}
                    loading={preparingScope || c.skillsLoading}
                    error={c.skillCatalogError}
                    onRetry={() => c.refreshSkillCatalog()}
                    search={skillSearch}
                    onSearch={setSkillSearch}
                    showSearch={!inlineSearch}
                    previewSide={inlineSearch ? undefined : previewSide}
                  />
                  {panel === "canvas" &&
                    !inlineSearch &&
                    c.creationFlow &&
                    c.creationFlow.methods.length > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="mt-1 w-full justify-start"
                        disabled={
                          !c.canStartSubmission || !!c.creationFlow.issue
                        }
                        onClick={() => {
                          resetSkillMenu();
                          setFlowEditor(contextKey);
                        }}
                      >
                        编排创作流程
                      </Button>
                    )}
                  {authorized &&
                    projectID &&
                    !c.denied &&
                    !drama &&
                    !homeGeneration &&
                    !inlineSearch && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="mt-1 w-full justify-start"
                        onClick={() => {
                          resetSkillMenu();
                          setPublisher(contextKey);
                        }}
                      >
                        我的方法
                      </Button>
                    )}
                </PopoverContent>
              </Popover>
            )}
            {drama && preferences}
            {!sideTools && mentionAction}
            {homeGeneration && projectControl}
            {inlineModel && actionsAtEnd && !drama && modelPicker}
          </div>
          <ComposerActions
            role="group"
            aria-label="模型与发送"
            className="ml-auto max-w-full shrink-0"
          >
            {!sideTools && usage}
            <span className="sr-only">对话模型</span>
            {!inlineModel && !drama && actionsAtEnd && modelPicker}
            {!sideTools && estimate}
            {needsRecovery && recoveryInNotice ? null : needsRecovery ? (
              <ComposerToolbarButton
                aria-label={label}
                title={label}
                disabled={disabled}
                aria-describedby={hintID}
                onClick={() =>
                  c.canRetrySubmission ? void c.send() : c.refresh()
                }
              >
                <RefreshCw />
                {label}
              </ComposerToolbarButton>
            ) : (
              <ComposerSend
                aria-label={label}
                aria-describedby={hintID}
                aria-busy={submitting || c.stopping}
                idle={disabled}
                streaming={!!c.active}
                disabled={disabled}
                onClick={() => {
                  if (!authorized) onChooseProject();
                  else if (c.active) void c.stop();
                  else void c.send();
                }}
              />
            )}
          </ComposerActions>
        </ComposerToolbar>
        <div
          id={hintID}
          role={showBlockedReason ? "status" : undefined}
          className={
            showBlockedReason
              ? "flex min-w-0 flex-wrap items-center gap-x-2 text-xs leading-5 text-muted-foreground"
              : "sr-only"
          }
        >
          {preparingScope
            ? "正在读取创作空间"
            : !authorized && !projectID && !c.denied
              ? "进入创作空间后发送"
              : (c.sendReason ?? "发送当前需求")}
          {showBlockedReason && alternative && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto max-w-full px-0 py-1 text-xs pointer-coarse:min-h-11"
              onClick={() => {
                c.changeSettings({ ...c.settings, modelKey: alternative.key });
                session?.editor.commands.focus();
              }}
            >
              <Typeset as="span" className="truncate">
                切换到 {modelPickerLabel(alternative)}
              </Typeset>
            </Button>
          )}
          {showBlockedReason &&
            session &&
            referenceID &&
            c.draft.labelState.allocations[referenceID] && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto max-w-full px-0 py-1 text-xs pointer-coarse:min-h-11"
                aria-label={
                  "从本次参考移除" +
                  referenceLabel(c.draft.labelState, referenceID)
                }
                onClick={() => removalRef.current?.(referenceID)}
              >
                移除{referenceLabel(c.draft.labelState, referenceID)}
              </Button>
            )}
        </div>
      </ComposerBar>
      {flowEditor === contextKey && c.creationFlow && authorized && (
        <FlowEditor
          control={c.creationFlow}
          onClose={() => setFlowEditor(undefined)}
          disabled={!c.canStartSubmission}
        />
      )}
      {publisher === contextKey && authorized && projectID && !c.denied && (
        <SkillPublisher
          key={projectID}
          projectID={projectID}
          skills={c.ownedSkills}
          loading={c.skillsLoading}
          error={c.skillCatalogError}
          onClose={() => setPublisher(undefined)}
          refresh={c.refreshSkillCatalog}
        />
      )}
    </>
  );
}
