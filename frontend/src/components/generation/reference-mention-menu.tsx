"use client";

import { Typeset } from "@/components/ui/typeset";
import { Fragment, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  AudioLines,
  ChevronRight,
  Clapperboard,
  Box,
  Type,
  ImageIcon,
  UserRound,
  Video,
  Plus,
  VideoIcon,
  FolderOpen,
} from "lucide-react";
import { unifiedSubjectModelIssue } from "@/components/subjects/unified-reference";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import { selectedSubjectMedia } from "@/components/subjects/unified-contracts";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { inComposition, type ComposerSession } from "./composer-session";
import {
  labelKind,
  referenceLabel,
  type PromptDraft,
  type ReferenceBinding,
} from "./prompt-document";
import type {
  CanvasMentionSource,
  CanvasReferenceSource,
} from "./reference-source";
import { LocalImage } from "./inline-references";
import { ReferenceThumbnail } from "./reference-thumbnail";
import { CanvasMentionIcon } from "./canvas-mention-label";
import { planningReferences, planningCapability } from "./planning-references";
import { useReferenceAdvice, type ThreadMedia } from "./thread-receipts";

const allCategories = [
  { kind: "subject", label: "主体", icon: UserRound },
  { kind: "image", label: "图片", icon: ImageIcon },
  { kind: "video", label: "视频", icon: Video },
  { kind: "audio", label: "音频", icon: AudioLines },
] as const;
const canvasCategories = [
  ...allCategories,
  { kind: "document", label: "文本", icon: Type },
  { kind: "storyboard", label: "分镜", icon: Clapperboard },
  { kind: "director", label: "3D 导演台", icon: Box },
] as const;
type Category = (typeof canvasCategories)[number]["kind"];

/** Both columns belong to the caret's popover; the editor keeps typing focus. */
type TextMention = { id: string; text: string; hint?: string };
export type TextMentionOptions = {
  heading: string;
  items: TextMention[];
  more?: { label: string; items: () => TextMention[] };
};

export function ReferenceMentionMenu({
  session,
  canvasNodes,
  textMentions,
  onTextMention,
  selectedNodes,
  onCanvasNode,
  draft,
  sources = [],
  canvas = false,
  projectID,
  scopeID,
  onMotion,
  query,
  busy,
  disabled,
  onReference,
  onSource,
  files,
  names,
  allowSubjects = true,
  planning = false,
  planningIssue,
  results = [],
  onPickMedia,
  model,
  subjectCandidates = [],
  subjectLoading = false,
  subjectError = "",
  onSubject,
  onCreateSubject,
  onBrowseSubjects,
}: {
  canvasNodes?: readonly CanvasMentionSource[];
  textMentions?: TextMentionOptions;
  onTextMention?: (text: string) => void;
  selectedNodes?: readonly { id: string }[];
  onCanvasNode?: (node: CanvasMentionSource) => void;
  session: ComposerSession;
  draft: PromptDraft;
  sources?: CanvasReferenceSource[];
  canvas?: boolean;
  projectID?: string;
  scopeID?: string;
  onMotion?: () => void;
  query: string;
  busy: boolean;
  disabled: boolean;
  onReference: (reference: ReferenceBinding) => void;
  onSource: (source: CanvasReferenceSource | ThreadMedia) => void;
  files?: ReadonlyMap<string, File>;
  names?: Record<string, string>;
  allowSubjects?: boolean;
  planning?: boolean;
  planningIssue?: string;
  results?: ThreadMedia[];
  onPickMedia?: () => void;
  model?: API.ModelResponse;
  subjectCandidates?: UnifiedSubject[];
  subjectLoading?: boolean;
  subjectError?: string;
  onSubject?: (subject: UnifiedSubject) => void;
  onCreateSubject?: () => void;
  onBrowseSubjects?: () => void;
}) {
  const canvasPrompt = !!canvasNodes && !!onCanvasNode;
  // A node mention references a canvas ID. File and subject bindings still
  // go through the model's own input roles.
  const advice = useReferenceAdvice(planning ? projectID : undefined);
  const permittedCategories = planning
    ? [
        ...allCategories,
        { kind: "document", label: "文档", icon: Type } as const,
      ]
    : allCategories.filter(({ kind }) => {
        if (kind === "subject") return allowSubjects;
        if (!model) return true;
        return model.input_roles?.some((role) => {
          const types: unknown =
            model.current_version?.limits?.roles?.[role]?.types;
          return Array.isArray(types) && types.includes(kind);
        });
      });
  const categories = canvasPrompt
    ? canvasCategories.filter(
        (entry) =>
          entry.kind !== "storyboard" ||
          canvasNodes.some((node) => node.shotNumber),
      )
    : permittedCategories;
  const [category, setCategory] = useState<Category | null>(null);
  const [column, setColumn] = useState<"categories" | "items">("categories");
  const [showTexts, setShowTexts] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const rootCommand = useRef<HTMLDivElement>(null);
  const itemsCommand = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 639px)");
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (inComposition(session.editor, event)) {
      // Leave the native IME action intact while bypassing the editor keymaps.
      event.stopImmediatePropagation();
      return;
    }
    if (!query && event.key === "ArrowLeft" && category) {
      event.preventDefault();
      event.stopImmediatePropagation();
      setColumn("categories");
      setCategory(null);
    } else if (event.key === "ArrowRight" && !query) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const active = rootCommand.current
        ?.querySelector('[role="option"][aria-selected="true"]')
        ?.getAttribute("data-value");
      const selected = categories.find((entry) => entry.kind === active);
      if (!selected && !category) return;
      setCategory(selected?.kind ?? category);
      setColumn("items");
    } else if (["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const target = query || column === "items" ? itemsCommand : rootCommand;
      if (
        canvasPrompt &&
        target === rootCommand &&
        category &&
        event.key !== "Enter"
      )
        setCategory(null);
      target.current?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: event.key,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  });
  useEffect(() => {
    const editor = session.editor.view.dom;
    const handle = (event: KeyboardEvent) => keyDown(event);
    editor.addEventListener("keydown", handle, true);
    return () => editor.removeEventListener("keydown", handle, true);
  }, [session]);
  const titleFor = (ref: ReferenceBinding) => {
    if (ref.source.kind === "subject" || ref.source.kind === "canvas_subject")
      return ref.source.description;
    if (ref.source.kind === "pending_upload")
      return files?.get(ref.id)?.name ?? "";
    if (ref.source.kind !== "media") return "";
    const id = ref.source.sourceId;
    return (
      names?.[id + ":" + ref.source.sourceVersion] ??
      sources.find(
        (source) => source.assetID === id && source.kind === ref.mediaKind,
      )?.title ??
      ""
    );
  };
  const matches = (text: string) =>
    text.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const unbound = sources.filter(
    (source) =>
      !draft.references.some(
        (ref) =>
          ref.source.kind === "media" &&
          ref.source.sourceId === source.assetID &&
          ref.mediaKind === source.kind,
      ),
  );
  const mentioned = new Set(
    draft.document.content.flatMap(
      (p) =>
        p.content?.flatMap((node) =>
          node.type === "reference" ? [node.attrs.referenceId] : [],
        ) ?? [],
    ),
  );
  const quickHeading = "输入“@”引用素材";
  const rowClass = "min-h-11";
  function canvasNodeRows(category?: Category) {
    if (!canvasNodes || !onCanvasNode) return null;
    const requested =
      category === "director"
        ? "导演台"
        : canvasCategories.find(({ kind }) => kind === category)?.label;
    const matching = canvasNodes.filter((node) => {
      const kind = node.shotNumber ? "分镜" : node.kind;
      if (
        category &&
        kind !== requested &&
        !(category === "document" && kind === "便签")
      )
        return false;
      return (
        matches(node.title) ||
        (!!kind && matches(kind)) ||
        (!!node.shotNumber &&
          matches(
            `第${node.shotNumber}镜 镜头${String(node.shotNumber).padStart(2, "0")}`,
          ))
      );
    });
    if (!matching.length) return null;
    if (selectedNodes?.length) {
      const selected = new Map(
        selectedNodes.map((node, index) => [node.id, index]),
      );
      matching.sort(
        (a, b) =>
          (selected.get(a.id) ?? selected.size) -
          (selected.get(b.id) ?? selected.size),
      );
    }
    return (
      <CommandGroup
        heading={category ? undefined : quickHeading}
        data-canvas-quick={(!category && !query) || undefined}
        onPointerMove={
          !category
            ? () => {
                setCategory(null);
                setColumn("categories");
              }
            : undefined
        }
      >
        {matching.map((node) => (
          <CommandItem
            key={node.id}
            value={"node:" + node.id}
            className={rowClass}
            disabled={disabled || busy}
            onSelect={() => onCanvasNode(node)}
          >
            <span
              aria-hidden
              className="grid size-7 shrink-0 place-items-center rounded-md bg-foreground/10 text-muted-foreground"
            >
              <CanvasMentionIcon kind={node.shotNumber ? "分镜" : node.kind} />
            </span>
            {node.shotNumber && (
              <Typeset
                as="span"
                variant="caption"
                aria-hidden
                className="tabular-nums"
              >
                {String(node.shotNumber).padStart(2, "0")}
              </Typeset>
            )}
            <Typeset as="span" className="truncate">
              {node.title}
            </Typeset>
          </CommandItem>
        ))}
      </CommandGroup>
    );
  }
  function subjectRows(manage = false) {
    if (!allowSubjects) return null;
    return (
      <>
        {manage && onCreateSubject && (
          <CommandItem
            value="create-subject"
            disabled={disabled || busy}
            onSelect={onCreateSubject}
          >
            <Plus />
            创建主体
          </CommandItem>
        )}
        {subjectLoading && (
          <CommandItem value="subjects-loading" disabled>
            正在读取主体
          </CommandItem>
        )}
        {subjectError && (
          <CommandItem value="subjects-error" disabled>
            {subjectError}
          </CommandItem>
        )}
        {onSubject &&
          subjectCandidates.map((subject) => (
            <CommandItem
              key={subject.id}
              value={`subject-${subject.id}`}
              disabled={disabled || busy}
              className={rowClass}
              onSelect={() => onSubject(subject)}
            >
              <ReferenceThumbnail aria-hidden="true">
                <UnifiedSubjectMedia
                  scopeID={scopeID}
                  media={selectedSubjectMedia(subject, subject.primary)}
                  label={subject.name}
                />
              </ReferenceThumbnail>
              <Typeset as="span" className="truncate">
                {subject.name}
              </Typeset>
            </CommandItem>
          ))}
        {manage &&
          !subjectLoading &&
          !subjectError &&
          !subjectCandidates.length && (
            <CommandItem value="subjects-empty" disabled>
              {query ? "没有匹配的主体" : "暂无主体"}
            </CommandItem>
          )}
        {manage && onBrowseSubjects && (
          <CommandItem
            value="browse-subjects"
            disabled={disabled || busy}
            onSelect={onBrowseSubjects}
          >
            <UserRound />
            全部主体
            <CommandShortcut>
              <ChevronRight />
            </CommandShortcut>
          </CommandItem>
        )}
      </>
    );
  }
  function thumbnail(kind: Category, Icon: typeof ImageIcon, asset?: string) {
    return (
      <ReferenceThumbnail aria-hidden="true">
        {canvas &&
        projectID &&
        asset &&
        (kind === "image" || kind === "video") ? (
          <ProjectMediaPreview
            projectID={projectID}
            id={asset}
            kind={kind}
            compact
          />
        ) : (
          <Icon />
        )}
      </ReferenceThumbnail>
    );
  }
  function resourceRows(kind?: Category, readyOnly = false) {
    return permittedCategories
      .filter((entry) => !kind || kind === entry.kind)
      .map(({ kind: itemKind, icon: Icon }) => {
        const references = draft.references.filter(
          (ref) =>
            labelKind(ref) === itemKind &&
            (planning || !unifiedSubjectModelIssue([ref], model)) &&
            matches(referenceLabel(draft.labelState, ref.id) + titleFor(ref)),
        );
        const connected = unbound.filter(
          (source) =>
            source.kind === itemKind &&
            matches(source.title) &&
            (!readyOnly || source.assetID),
        );
        return (
          <Fragment key={itemKind}>
            {references.map((ref) => (
              <CommandItem
                key={ref.id}
                value={ref.id}
                disabled={disabled || busy}
                data-checked={mentioned.has(ref.id)}
                className={rowClass}
                onSelect={() => onReference(ref)}
              >
                {ref.source.kind === "pending_upload" &&
                itemKind === "image" &&
                files?.has(ref.id) ? (
                  <ReferenceThumbnail aria-hidden>
                    <LocalImage file={files.get(ref.id)!} />
                  </ReferenceThumbnail>
                ) : (
                  thumbnail(
                    itemKind,
                    Icon,
                    ref.source.kind === "media"
                      ? ref.source.sourceId
                      : undefined,
                  )
                )}
                <Typeset as="span" className="truncate">
                  {referenceLabel(draft.labelState, ref.id)}
                  {titleFor(ref) ? ` · ${titleFor(ref)}` : ""}
                </Typeset>
                {mentioned.has(ref.id) && (
                  <span className="sr-only">已引用</span>
                )}
              </CommandItem>
            ))}
            {connected.map((source) => {
              const id = JSON.stringify([
                source.nodeID,
                source.assetID,
                "edgeID" in source ? source.edgeID : null,
              ]);
              return (
                <CommandItem
                  key={id}
                  value={id}
                  className={rowClass}
                  disabled={disabled || busy || !source.assetID}
                  onSelect={() => onSource(source)}
                >
                  {thumbnail(itemKind, Icon, source.assetID)}
                  <Typeset as="span" className="truncate">
                    {source.title}
                  </Typeset>
                  {!source.assetID && (
                    <CommandShortcut>待补内容</CommandShortcut>
                  )}
                </CommandItem>
              );
            })}
          </Fragment>
        );
      });
  }
  const moreTexts = textMentions?.more;
  const scriptRows =
    textMentions?.items.length && onTextMention ? (
      <CommandGroup heading={textMentions.heading}>
        {moreTexts && (
          <CommandItem
            value="toggle-text-options"
            onSelect={() => setShowTexts(!showTexts)}
            disabled={disabled || busy}
          >
            <ChevronRight
              aria-hidden
              className={showTexts ? "rotate-90" : undefined}
            />
            {showTexts ? "收起列表" : moreTexts.label}
          </CommandItem>
        )}
        {(showTexts && moreTexts ? moreTexts.items() : textMentions.items).map(
          (row) => (
            <CommandItem
              key={row.id}
              value={"text/" + row.id}
              disabled={disabled || busy}
              onSelect={() => onTextMention(row.text)}
            >
              <Type aria-hidden />
              <Typeset as="span" className="shrink-0">
                {row.text}
              </Typeset>
              {row.hint && (
                <Typeset as="span" variant="caption" className="truncate">
                  {row.hint}
                </Typeset>
              )}
            </CommandItem>
          ),
        )}
      </CommandGroup>
    ) : null;
  function candidates(kind?: Category) {
    const categoryName = categories.find((entry) => entry.kind === kind)?.label;
    return (
      <Command
        key={kind ?? "search"}
        ref={itemsCommand}
        shouldFilter={false}
        className="h-auto"
        onMouseDown={(event) => event.preventDefault()}
        onPointerMove={() => setColumn("items")}
      >
        <CommandList
          aria-label={categoryName ? `${categoryName}引用候选` : "搜索引用候选"}
          className="max-h-[min(20rem,var(--radix-popover-content-available-height))]"
        >
          <CommandEmpty className="p-0">
            <Empty>
              <EmptyDescription>
                {query ? "没有匹配的参考" : "暂无相关节点"}
              </EmptyDescription>
            </Empty>
          </CommandEmpty>
          {!kind && scriptRows}
          {canvasNodeRows(kind)}
          <CommandGroup
            heading={kind === "subject" && canvas ? "主体库" : undefined}
          >
            {(!kind || kind === "subject") &&
              subjectRows(!canvas && !!(onSubject || onCreateSubject))}
            {resourceRows(kind)}
          </CommandGroup>
        </CommandList>
      </Command>
    );
  }
  if (planning && !canvasPrompt) {
    const issue =
      planningIssue ??
      planningReferences(draft.references).problem(model)?.reason;
    const ordinals = { image: 0, video: 0 };
    const available = results
      .map((item) => ({
        ...item,
        title: item.title + " " + ++ordinals[item.kind],
      }))
      .filter(
        (item) =>
          matches(item.title) &&
          !draft.references.some(
            ({ source }) =>
              source.kind === "media" &&
              source.sourceId === item.assetID &&
              source.sourceVersion === String(item.revision),
          ),
      );
    return (
      <Command
        ref={query ? itemsCommand : rootCommand}
        className="h-auto"
        shouldFilter={false}
        onMouseDown={(event) => event.preventDefault()}
      >
        <CommandList
          aria-label="引用素材"
          className="max-h-[min(24rem,var(--radix-popover-content-available-height))]"
        >
          <Typeset variant="caption" className="px-3 py-2 leading-5">
            {!projectID
              ? "请进入有编辑权限的项目后添加参考。"
              : (issue ??
                (model
                  ? `支持${planningCapability(model)}`
                  : "请选择可用的对话模型。"))}
          </Typeset>
          <CommandEmpty>
            {query ? "没有匹配的参考" : "还没有添加参考素材"}
          </CommandEmpty>
          {scriptRows}
          {draft.references.length > 0 && (
            <CommandGroup heading="本次参考">{resourceRows()}</CommandGroup>
          )}
          {available.length > 0 && projectID && (
            <CommandGroup heading="本次对话作品">
              {available.map((item) => (
                <CommandItem
                  key={item.nodeID}
                  value={"result/" + item.nodeID}
                  disabled={busy || disabled}
                  className={rowClass}
                  onSelect={() => onSource(item)}
                >
                  <ReferenceThumbnail aria-hidden>
                    <ProjectMediaPreview
                      projectID={projectID}
                      id={item.assetID}
                      kind={item.kind}
                      revision={item.revision}
                      compact
                    />
                  </ReferenceThumbnail>
                  <Typeset as="span" className="truncate">
                    {item.title}
                  </Typeset>
                  <CommandShortcut>
                    {advice?.(item) ?? `版本 ${item.revision}`}
                  </CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {onPickMedia && !query && (
            <CommandGroup>
              <CommandItem
                value="pick-media"
                className={rowClass}
                disabled={busy || disabled}
                onSelect={onPickMedia}
              >
                <FolderOpen />
                从项目添加素材
              </CommandItem>
            </CommandGroup>
          )}
          {allowSubjects && (onSubject || onCreateSubject) && (
            <CommandGroup heading="主体库">{subjectRows(!query)}</CommandGroup>
          )}
        </CommandList>
      </Command>
    );
  }
  if (query) return candidates();
  return (
    <Command
      ref={rootCommand}
      label={canvasPrompt ? quickHeading : undefined}
      className="h-auto"
      shouldFilter={false}
      disablePointerSelection={narrow}
      onValueChange={(value) => {
        if (!canvas && !canvasPrompt)
          setCategory(
            categories.find((entry) => entry.kind === value)?.kind ?? null,
          );
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <CommandList
        aria-label="引用类型"
        className="max-h-[min(28rem,var(--radix-popover-content-available-height))]"
      >
        <CommandEmpty>暂无可用参考</CommandEmpty>
        {scriptRows}
        {canvasNodeRows()}
        {canvasPrompt && canvasNodes.length > 0 && <CommandSeparator />}
        {canvas && !canvasPrompt ? (
          <>
            <CommandGroup
              heading={quickHeading}
              onPointerMove={() => setCategory(null)}
            >
              {subjectRows()}
              {resourceRows(undefined, true)}
            </CommandGroup>
            <CommandSeparator />
          </>
        ) : !canvasPrompt && (onSubject || onCreateSubject) ? (
          <CommandGroup heading="可能@的内容">{subjectRows(true)}</CommandGroup>
        ) : null}
        <CommandGroup
          data-mention-categories=""
          heading={canvas || canvasPrompt ? "添加参考" : "引用参考"}
        >
          {categories.map(({ kind, label, icon: Icon }) => (
            <Popover
              key={kind}
              open={!narrow && category === kind}
              onOpenChange={(open) => {
                if (!open && category === kind) {
                  setCategory(null);
                  setColumn("categories");
                }
              }}
            >
              <PopoverAnchor asChild>
                <CommandItem
                  value={kind}
                  className={rowClass}
                  aria-haspopup="listbox"
                  aria-expanded={category === kind}
                  onPointerMoveCapture={(event) => {
                    if (!narrow && event.pointerType !== "touch") {
                      setCategory(kind);
                      setColumn("categories");
                    }
                  }}
                  onSelect={() => {
                    setCategory(kind);
                    setColumn("items");
                  }}
                >
                  {canvasPrompt ? (
                    <CanvasMentionIcon
                      kind={kind === "director" ? "导演台" : label}
                    />
                  ) : (
                    <Icon />
                  )}
                  <Typeset as="span">{label}</Typeset>
                  <CommandShortcut>
                    <ChevronRight />
                  </CommandShortcut>
                </CommandItem>
              </PopoverAnchor>
              {narrow && category === kind ? (
                <div
                  className="pl-4"
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  {candidates(kind)}
                </div>
              ) : null}
              {!narrow ? (
                <PopoverContent
                  data-canvas-mention-menu={canvasPrompt ? "" : undefined}
                  data-canvas-no-zoom={canvasPrompt || undefined}
                  data-canvas-shortcuts-ignore={canvasPrompt || undefined}
                  side={canvasPrompt ? "left" : "right"}
                  align="start"
                  sideOffset={4}
                  collisionPadding={16}
                  className="max-h-(--radix-popover-content-available-height) w-60 overflow-hidden p-0"
                  aria-label={`${label}引用候选`}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  onOpenAutoFocus={(event) => event.preventDefault()}
                  onCloseAutoFocus={(event) => event.preventDefault()}
                  onInteractOutside={(event) => {
                    if (
                      session.editor.view.dom.contains(event.target as Node) ||
                      rootCommand.current?.contains(event.target as Node)
                    )
                      event.preventDefault();
                  }}
                >
                  {candidates(kind)}
                </PopoverContent>
              ) : null}
            </Popover>
          ))}
          {onMotion && (
            <CommandItem
              value="motion"
              className={rowClass}
              disabled={disabled || busy}
              onPointerMove={() => setCategory(null)}
              onSelect={onMotion}
            >
              <VideoIcon />
              运镜
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
