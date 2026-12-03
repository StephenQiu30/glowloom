"use client";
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
  ArrowUp,
  AtSign,
  LoaderCircle,
  SlidersHorizontal,
  Sparkles,
  Square,
  WandSparkles,
  X,
  RefreshCw,
} from "lucide-react";
import { cn } from "cn";
import { PromptEditor } from "@/components/generation/prompt-editor";
import type {
  PromptDocument,
  ReferenceBinding,
} from "@/components/generation/prompt-document";
import type { ComposerSession } from "@/components/generation/composer-session";
import { canonical } from "@/components/generation/draft-save";
import { ReferenceControls } from "@/components/generation/reference-controls";
import { ReferenceStack } from "@/components/generation/reference-stack";
import { ModelPicker } from "@/components/generation/model-picker";
import {
  ComposerToolbar,
  ComposerToolbarActions,
  ComposerToolbarButton,
  ComposerPopoverContent,
} from "@/components/generation/composer-toolbar";
import {
  ConversationSkillPicker,
  type CatalogSkill,
} from "./conversation-skill-picker";
import { Field, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { ComposerLight } from "@/components/generation/composer-light";
import { InputGroup } from "@/components/ui/input-group";
import { Input } from "@/components/ui/input";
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
  attachReference: (reference: ReferenceBinding) => boolean;
};

export function ConversationComposer({
  ref,
  conversation: c,
  contextKey,
  projectID,
  authorized,
  onChooseProject,
  headerActions,
  projectControl,
  projectSetting,
  welcome = false,
  compactEntry = false,
  panel = false,
  initialSkillsOpen = false,
  homeGeneration = false,
  showIdleLight = false,
  textReference,
}: {
  ref?: Ref<ConversationComposerHandle>;
  conversation: ConversationController;
  contextKey: string;
  projectID: string;
  authorized: boolean;
  onChooseProject: () => void;
  headerActions?: ReactNode;
  projectControl?: ReactNode;
  projectSetting?: ReactNode;
  welcome?: boolean;
  compactEntry?: boolean | "landing";
  panel?: boolean | "canvas";
  initialSkillsOpen?: boolean;
  homeGeneration?: boolean;
  showIdleLight?: boolean;
  textReference?: DraftTextReference;
}) {
  const [session, setSession] = useState<ComposerSession | null>(null);
  const [skillSearch, setSkillSearch] = useState("");
  const [skillsOpen, setSkillsOpen] = useState(initialSkillsOpen);
  const anchor = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState("");
  const [previewSide, setPreviewSide] = useState<"left" | "right">();
  const skillsFromEditor = useRef(false);
  const [inlineSearch, setInlineSearch] = useState(false);
  const skillQuery = skillSearch.trim().toLowerCase();
  const skills = c.skills.filter(isVersionedSkill);
  const matchingSkills = skills.filter(
    (skill) =>
      !skillQuery ||
      skill.name?.toLowerCase().includes(skillQuery) ||
      skill.description?.toLowerCase().includes(skillQuery),
  );
  const activeSkill =
    matchingSkills.find((skill) => skill.skill_id === highlight) ??
    matchingSkills[0];
  const [replicaID] = useState(() => crypto.randomUUID());
  const { editorDraft, textReferences } = useMemo(() => {
    const textReferences: {
      paragraph: PromptDocument["content"][number];
      key: string;
      label: string;
    }[] = [];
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
  }, [c.draft, textReference]);
  const [initial] = useState(() => structuredClone(editorDraft));
  const last = useRef(canonical(initial));
  const budgetID = useId(),
    hintID = useId();
  useImperativeHandle(
    ref,
    () => ({
      focusPrompt() {
        if (session && !session.editor.isDestroyed)
          session.editor.commands.focus();
      },
      attachReference(reference) {
        return session?.insertReference(reference, false) ?? false;
      },
    }),
    [session],
  );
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
  const hasInput = !!draftText(c.draft).trim() || c.draft.references.length > 0;
  function resetSkillMenu() {
    skillsFromEditor.current = false;
    setInlineSearch(false);
    setSkillSearch("");
    setHighlight("");
    setSkillsOpen(false);
  }
  function openSkillShortcut() {
    if (!session || session.editor.isDestroyed) return;
    const { $from, empty } = session.editor.state.selection;
    if (empty && !$from.parent.content.size) {
      session.editor.chain().focus().insertContent("/").run();
      skillsFromEditor.current = true;
      setInlineSearch(true);
    }
    setSkillSearch("");
    setHighlight("");
    setSkillsOpen(true);
    c.refreshSkillCatalog();
  }
  function selectMethod(skill: CatalogSkill) {
    const selected = c.settings.skills.some((pin) =>
      isSameSkillVersion(pin, skill),
    );
    if (c.skillsLoading || (!skill.enabled && !selected)) return;
    if (skillsFromEditor.current && session) {
      const { $from } = session.editor.state.selection;
      if ($from.parent.textContent.startsWith("/"))
        session.editor.commands.deleteRange({
          from: $from.start(),
          to: $from.pos,
        });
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
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return resetSkillMenu();
    if (!activeSkill) return;
    if (event.key === "Enter") return selectMethod(activeSkill);
    const offset = event.key === "ArrowDown" ? 1 : -1;
    setHighlight(
      matchingSkills[
        (matchingSkills.indexOf(activeSkill) + offset + matchingSkills.length) %
          matchingSkills.length
      ].skill_id,
    );
  }
  function mention() {
    session?.editor.commands.focus();
    session?.editor.commands.insertContent("@");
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
        ? !c.canSend
        : !hasInput;
  const inlineReferences = Boolean(compactEntry || textReference);
  const modelPicker = (
    <ModelPicker
      compact
      label={textReference && !compactEntry ? "创意模型" : "对话模型"}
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
  const referenceControls = session ? (
    <ReferenceControls
      session={session}
      draft={c.draft}
      projectID={projectID}
      model={c.model}
      compact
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
  return (
    <InputGroup
      ref={anchor}
      data-variant="composer"
      className={cn(
        "conversation-composer creation-input-surface creation-composer relative w-full flex-col items-stretch p-4 text-left",
        textReference && "p-3",
      )}
      data-welcome={welcome}
      data-storyboard-input={!!textReference || undefined}
      data-compact-entry={compactEntry || undefined}
      data-has-input={(compactEntry === "landing" && hasInput) || undefined}
      data-home-generation={homeGeneration || undefined}
      aria-label="创作输入"
    >
      {showIdleLight && (
        <ComposerLight quiet={hasInput || c.phase !== "idle" || !!c.active} />
      )}
      {c.quote ? (
        <div className="mb-3 flex items-start gap-2 rounded-lg border-l-2 bg-muted/60 px-3 py-2 text-sm">
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-xs text-muted-foreground">引用回复</p>
            <p className="line-clamp-2 break-words whitespace-pre-wrap">
              {c.quote.text}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 max-md:size-11"
            aria-label="移除引用"
            onClick={c.clearQuote}
          >
            <X />
          </Button>
        </div>
      ) : null}
      {c.settings.skills.length > 0 && (
        <div aria-label="已选技能" className="mb-2 flex flex-wrap gap-1.5">
          {c.settings.skills.map((pin) => {
            const skill = skills.find((item) => isSameSkillVersion(pin, item));
            const title = skill?.name || pin.builtin_name || "已选技能";
            return (
              <Button
                key={pin.skill_id}
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 rounded-full px-2 text-xs"
                aria-label={`移除技能 ${title}`}
                onClick={() =>
                  c.changeSettings({
                    ...c.settings,
                    skills: c.settings.skills.filter(
                      (item) => item.skill_id !== pin.skill_id,
                    ),
                  })
                }
              >
                <WandSparkles />
                {title}
                <X />
              </Button>
            );
          })}
        </div>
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
                    content: content.length ? content : [{ type: "paragraph" }],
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
          onKeyDownCapture={(event) => {
            if (skillsOpen) {
              navigateSkills(event);
              return;
            }
            const selection = session?.editor.state.selection;
            if (
              event.key === "/" &&
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey &&
              selection?.empty &&
              selection.$from.parent.content.size === 0
            ) {
              event.preventDefault();
              openSkillShortcut();
            }
          }}
        >
          <PromptEditor
            label="对话创作输入"
            contextKey={contextKey}
            replicaId={replicaID}
            draft={initial}
            placeholder={
              textReference
                ? "输入想法，或用 @ 引用素材"
                : panel === "canvas"
                  ? "输入想法、剧本或上传参考，支持 / 使用技能，@ 添加主体，和 Agent 一起创作"
                  : panel
                    ? "输入想法、剧本或参考，用 / 选技能，@ 引用素材"
                    : compactEntry
                      ? "输入想法、剧本或上传参考"
                      : homeGeneration
                        ? "输入想法、剧本或参考，用 / 选技能，@ 引用素材"
                        : "输入想法、剧本或上传参考，支持 / 使用技能，@ 添加主体，和 Agent 一起创作"
            }
            placeholderContent={
              inlineReferences &&
              compactEntry !== "landing" &&
              !panel ? undefined : (
                <>
                  {homeGeneration
                    ? "输入想法、剧本或参考，用 "
                    : "输入想法、剧本或上传参考，支持 "}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="使用技能快捷入口"
                    onClick={openSkillShortcut}
                  >
                    /
                  </Button>{" "}
                  {homeGeneration ? "选技能， " : "使用技能， "}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="添加主体快捷入口"
                    disabled={!session}
                    onClick={mention}
                  >
                    @
                  </Button>{" "}
                  {homeGeneration ? "引用素材" : "添加主体，和 Agent 一起创作"}
                </>
              )
            }
            className={cn(
              "prompt-editor",
              textReference
                ? "min-h-12"
                : "min-h-(--creation-prompt-min-height)",
            )}
            inputGroup
            onReady={setSession}
            onChange={(snapshot, transaction) => {
              if (skillsFromEditor.current && transaction) {
                const { $from, empty } = transaction.selection;
                const prefix = $from.parent.textBetween(0, $from.parentOffset);
                if (
                  empty &&
                  prefix.startsWith("/") &&
                  $from.parentOffset === $from.parent.content.size
                )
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
              if (!authorized && hasInput && compactEntry === "landing")
                onChooseProject();
              else if (c.canSend) void c.send();
            }}
          />
        </div>
      </div>
      <ComposerToolbar
        className="mt-3 flex-wrap"
        aria-label="对话创作工具"
        role="group"
      >
        {inlineReferences && referenceControls}
        {inlineReferences && !panel && modelPicker}
        {headerActions ?? (
          <span
            className="flex h-(--toolbar-control-size) items-center gap-1.5 rounded-lg bg-accent/60 px-2.5 text-sm font-medium text-foreground"
            data-welcome={welcome}
          >
            <Sparkles aria-hidden="true" className="size-(--ui-icon-size)" />
            Agent 模式
          </span>
        )}
        {!homeGeneration && projectControl}
        <Popover>
          <PopoverTrigger asChild>
            <ComposerToolbarButton
              type="button"
              variant="ghost"
              size="sm"
              aria-label="创作设置"
            >
              <SlidersHorizontal aria-hidden="true" />
              <span
                className={cn(
                  "max-sm:sr-only",
                  (textReference || panel) && "sr-only",
                )}
              >
                创作设置
              </span>
            </ComposerToolbarButton>
          </PopoverTrigger>
          <ComposerPopoverContent
            width="compact"
            side="top"
            align="start"
            className="gap-3"
          >
            <PopoverTitle>创作设置</PopoverTitle>
            {projectSetting}
            <Field>
              <FieldLabel htmlFor={budgetID}>本轮预算上限（元）</FieldLabel>
              <Input
                id={budgetID}
                inputMode="decimal"
                value={c.settings.budget}
                onChange={(event) =>
                  c.changeSettings({
                    ...c.settings,
                    budget: event.target.value,
                  })
                }
              />
            </Field>
            <p className="text-xs leading-5 text-muted-foreground">
              对话模型用于理解需求。图片、视频等生成模型与参数会在具体方案中确认；实际费用按任务回执显示。
            </p>
          </ComposerPopoverContent>
        </Popover>
        <Popover
          open={skillsOpen}
          onOpenChange={(open) => {
            if (open) {
              setSkillsOpen(true);
              c.refreshSkillCatalog();
            } else resetSkillMenu();
          }}
        >
          <PopoverAnchor virtualRef={anchor} />
          <PopoverTrigger asChild>
            <ComposerToolbarButton
              type="button"
              variant="ghost"
              aria-label="选择技能或专家"
              size="sm"
            >
              <WandSparkles aria-hidden="true" />
              <span className={panel ? "sr-only" : "max-sm:sr-only"}>
                技能与专家
                {c.settings.skills.length ? ` ${c.settings.skills.length}` : ""}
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
              if (skillsFromEditor.current) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (session && !session.editor.isDestroyed)
                session.editor.commands.focus();
            }}
            onInteractOutside={(event) => {
              if (
                skillsFromEditor.current &&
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
              onHighlight={(skill) => setHighlight(skill.skill_id)}
              onSelect={selectMethod}
              loading={c.skillsLoading}
              search={skillSearch}
              onSearch={setSkillSearch}
              showSearch={!inlineSearch}
              previewSide={previewSide}
            />
          </PopoverContent>
        </Popover>
        {(!inlineReferences || panel) && (
          <ComposerToolbarButton
            type="button"
            variant="ghost"
            size="icon"
            aria-label="添加主体或素材引用"
            disabled={!session}
            onClick={mention}
          >
            <AtSign aria-hidden="true" />
          </ComposerToolbarButton>
        )}
        {homeGeneration && projectControl}
        <ComposerToolbarActions
          appearance="plain"
          aria-label="模型与发送"
          className="ml-auto max-w-full shrink-0"
        >
          <span className="sr-only">对话模型</span>
          {(!inlineReferences || panel) && modelPicker}
          <ComposerToolbarButton
            type="button"
            variant="default"
            size="icon"
            aria-label={label}
            aria-describedby={hintID}
            disabled={disabled}
            className="rounded-full!"
            onClick={() => {
              if (!authorized) {
                onChooseProject();
                return;
              }
              if (c.active) void c.stop();
              else if (unknown && !c.canRetrySubmission) c.refresh();
              else void c.send();
            }}
          >
            {submitting || c.stopping ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" />
            ) : c.active ? (
              <Square className="fill-current" />
            ) : unknown ? (
              <RefreshCw />
            ) : (
              <ArrowUp />
            )}
          </ComposerToolbarButton>
        </ComposerToolbarActions>
      </ComposerToolbar>
      <p id={hintID} className="sr-only">
        {c.sendReason ?? "发送当前需求"}
      </p>
    </InputGroup>
  );
}
