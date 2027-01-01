"use client";
import { Typeset } from "@/components/ui/typeset";
import { ComposerAttachmentChip } from "@/components/ui/assistant-ui/elements/composer";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import dynamic from "next/dynamic";
import { cn } from "cn";
import {
  Plus,
  Ellipsis,
  MousePointer2,
  ImageIcon,
  Video,
  AudioLines,
  FileText,
  UserRound,
  Upload,
  FolderOpen,
  Scan,
  Link2,
  X,
  ArrowLeft,
  Search,
  Copy,
  ClipboardPaste,
  type LucideIcon,
  Type,
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
} from "@/components/ui/popover";
import {
  Command,
  CommandInput,
  CommandList,
  CommandGroup,
  CommandItem,
  CommandEmpty,
  CommandSeparator,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getMediaPreview } from "@/api/media";
import { getSubjectVersion } from "@/api/subjects";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import {
  subjectError,
  type UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import {
  unifiedSubjectBinding,
  unifiedReferencePreview,
  unifiedSubjectModelIssue,
  supportsSubjectMedia,
  subjectSupported,
} from "@/components/subjects/unified-reference";
import { getCanvas } from "@/api/canvases";
import {
  localCanvasSubjectReference,
  requireCanvasSubjectVersion,
} from "@/components/canvas/lib/canvas-subject-source";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { useSubjectPage } from "@/components/subjects/use-subject-page";
import {
  referenceRoleLabel,
  mediaBinding,
  type CanvasMentionContext,
  type CanvasLinkedReferenceSource,
  type CanvasReferenceSource,
  type CanvasSubjectReferenceSource,
} from "./reference-source";
import { Field, FieldLabel } from "@/components/ui/field";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useImperativeHandle,
  type Ref,
  useState,
  useId,
  useMemo,
  type ComponentProps,
} from "react";
import {
  resolvePromptUpload,
  validatePromptFragment,
} from "@/api/promptEditor";
import { draftRequest } from "./draft-save";
import { validatePromptDraft } from "./prompt-document";
import { Button } from "@/components/ui/button";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@/components/ui/dialog";

import {
  ProjectMediaPicker,
  ProjectMediaPreview,
} from "@/components/media/project-media";
import { subjectText, type Subject } from "@/components/subjects/contracts";
import { uploadMediaAsset } from "@/api/media";
import { validateUpload } from "@/components/media/library";
import { ReferenceSearch } from "./reference-search";
import {
  ReferenceMentionMenu,
  type TextMentionOptions,
} from "./reference-mention-menu";
import { planningKinds } from "./planning-references";
import {
  useThreadMedia,
  resultReferenceError,
  type ThreadMedia,
} from "./thread-receipts";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { ReferenceStack } from "./reference-stack";
import { ReferenceRoleSlot } from "./reference-role-slot";
import { ReferenceThumbnail } from "./reference-thumbnail";
import { InlineReferences, LocalImage } from "./inline-references";
import { ComposerSession } from "./composer-session";
import {
  referenceLabel,
  type MediaKind,
  type PromptDraft,
  type ReferenceBinding,
} from "./prompt-document";
const referencePopoverClass =
  "max-h-[min(32rem,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-32px)] overflow-y-auto";
const referenceTileClass = "relative flex-col overflow-hidden border-0 p-0";

const UnifiedSubjectLibrary = dynamic(() =>
  import("@/components/subjects/unified-library").then(
    (module) => module.UnifiedSubjectLibrary,
  ),
);
const UnifiedSubjectEditor = dynamic(() =>
  import("@/components/subjects/unified-editor").then(
    (module) => module.UnifiedSubjectEditor,
  ),
);
export { mediaBinding };
export function subjectBinding(
  subject: Subject,
  role: string,
): ReferenceBinding {
  const text = subjectText(subject);
  return {
    id: crypto.randomUUID(),
    bindingGeneration: 1,
    mediaKind: "image",
    role,
    order: 0,
    source: {
      kind: "subject",
      sourceId: subject.head.id,
      sourceVersion: subject.current.id!,
      description:
        text.name + (text.description ? "：" + text.description : ""),
      media:
        subject.current.character?.looks
          ?.filter((l) => l.default)
          .flatMap((l) => l.references ?? [])
          .map((r) => ({
            sourceId: r.media!.asset_id!,
            sourceVersion: String(r.media!.revision),
            mediaKind: "image" as const,
          })) ?? [],
    },
  };
}
export function ReferenceControls({
  session,
  draft,
  projectID,
  model,
  disabled = false,
  authorized = false,
  compact = false,
  canvasLayout = false,
  canvasImage = false,
  onStartReferenceSelection,
  inline = false,
  home = false,
  frameSlots,
  assistant = false,
  planning = false,
  planningIssue,
  removalRef,
  allowDocuments = assistant,
  canvasMentions,
  textMentions,
  canvasSources,
  canvasSubjectSources,
  onDisconnect,
  extraCanvasNodes,
  incomingSources,
  onMotion,
  canvasActions,
  onChooseProject,
}: {
  session: ComposerSession;
  draft: PromptDraft;
  projectID: string;
  model?: API.ModelResponse;
  disabled?: boolean;
  authorized?: boolean;
  compact?: boolean;
  canvasLayout?: boolean;
  canvasImage?: boolean;
  onStartReferenceSelection?: () => void;
  inline?: boolean;
  home?: boolean;
  frameSlots?: ("first_frame" | "last_frame")[];
  assistant?: boolean;
  planning?: boolean;
  planningIssue?: string;
  removalRef?: Ref<(id: string) => void>;
  allowDocuments?: boolean;
  canvasMentions?: CanvasMentionContext;
  textMentions?: (query: string) => TextMentionOptions;
  canvasSources?: CanvasReferenceSource[];
  canvasSubjectSources?: CanvasSubjectReferenceSource[];
  onDisconnect?: (edgeID: string) => boolean;
  extraCanvasNodes?: readonly { id: string }[];
  incomingSources?: CanvasLinkedReferenceSource[];
  onMotion?: () => void;
  canvasActions?: readonly {
    label: string;
    icon: LucideIcon;
    onSelect: () => void;
  }[];
  onChooseProject?: () => void;
}) {
  const actorID = useOptionalSession()?.actor.id;
  const scopeID = useSpace().selected?.id;
  const referenceOwner = useMemo(
    () => ({ actorID, scopeID, projectID, session }),
    [actorID, scopeID, projectID, session],
  );
  const { context: referenceContext, current: referenceCurrent } =
    useRequestContextOwner(referenceOwner, scopeID);
  const referenceScopeCurrent =
    referenceCurrent && !!scopeID && referenceContext.scopeID === scopeID;
  const activeReferenceOwner = useRef<typeof referenceOwner | null>(null);
  const displayLabel = (id: string) =>
    session.referencePending(id)
      ? "待确认引用"
      : referenceLabel(draft.labelState, id);
  const formFieldId = useId();

  const [picker, setPicker] = useState<{
      kind: MediaKind;
      replace?: string;
      fromCanvasMenu?: boolean;
      role?: string;
      range?: { from: number; to: number };
      inline?: boolean;
    } | null>(null),
    [menuOpen, setMenu] = useState(false),
    [search, setSearch] = useState(""),
    [role, setRole] = useState("reference_image"),
    [error, setError] = useState(""),
    [remove, setRemove] = useState<string | null>(null),
    [review, setReview] = useState(false);
  type SubjectDialog = {
    kind: "library" | "create";
    inline: boolean;
    replace?: string;
    range?: { from: number; to: number };
  };
  const [openSubject, setOpenSubject] = useState<SubjectDialog | null>(null);
  const subjectDialog = referenceCurrent ? openSubject : null;
  const menu = referenceCurrent && menuOpen;
  const [subjectRefresh, setSubjectRefresh] = useState(0);
  const [openLookup, setLookup] = useState<{
    query: string;
    seq: number;
    range?: { from: number; to: number };
  } | null>(null);
  const lookup = referenceScopeCurrent ? openLookup : null;
  const [files, setFiles] = useState(() => new Map<string, File>());
  const [unavailablePaste, setUnavailablePaste] = useState<string | null>(null);
  const [detailsID, setDetailsID] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const canvasActionOwnsFocus = useRef(false);
  const [sourceKind, setSourceKind] = useState<"canvas" | "library" | null>(
    null,
  );
  const [sourceQuery, setSourceQuery] = useState("");
  const [sourceReading, setSourceReading] = useState<{
    owner: typeof referenceOwner;
    nodeID: string;
  } | null>(null);
  const readingSource =
    referenceCurrent && sourceReading?.owner === referenceOwner
      ? sourceReading.nodeID
      : null;
  const sourceRequest = useRef<AbortController | null>(null);
  const results = useThreadMedia(
    planning && authorized && referenceScopeCurrent ? projectID : undefined,
  );
  const currentSources = useRef({
    results,
    canvasSources,
    canvasSubjectSources,
    incomingSources,
  });
  useEffect(() => {
    currentSources.current = {
      results,
      canvasSources,
      canvasSubjectSources,
      incomingSources,
    };
  }, [canvasSources, canvasSubjectSources, incomingSources, results]);
  useLayoutEffect(() => {
    activeReferenceOwner.current = referenceOwner;
    return () => {
      activeReferenceOwner.current = null;
      sourceRequest.current?.abort();
      sourceRequest.current = null;
    };
  }, [referenceContext, referenceOwner]);
  const referenceUploadInput = useRef<HTMLInputElement>(null);
  const canvasAddButton = useRef<HTMLButtonElement>(null);
  const referenceStackAnchor = useRef<HTMLDivElement>(null);
  const directUpload = home && !assistant && !inline && draft.mode !== "motion";
  const stackAnchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          referenceStackAnchor.current?.getBoundingClientRect() ??
          new DOMRect(),
      },
    }),
    [],
  );
  const inlineSource = useRef(false);
  const [confirmFile, setConfirmFile] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  function rememberAsset(asset: API.AssetSummary) {
    const name = asset.file_name;
    if (name && asset.id)
      setNames((prev) => ({
        ...prev,
        [asset.id + ":" + asset.revision]: name,
      }));
  }
  const [uploading, setUploading] = useState<string[]>([]);
  const [mentionState, setMention] = useState<{
    range: { from: number; to: number };
    index: number;
  } | null>(null);
  const mention = referenceCurrent ? mentionState : null;
  const [transientOwner, setTransientOwner] = useState(referenceOwner);
  if (transientOwner !== referenceOwner) {
    setTransientOwner(referenceOwner);
    setOpenSubject(null);
    setLookup(null);
    setMention(null);
    setMenu(false);
    setSearch("");
  }
  const subjectRole =
    draft.mode === "avatar" || draft.mode === "motion"
      ? "character_image"
      : "subject";
  const allowSubjects =
    (!scopeID || (authorized && referenceScopeCurrent)) &&
    (planning ||
      ["image", "video", "audio"].some((kind) =>
        supportsSubjectMedia(model, subjectRole, kind),
      ));
  const canBrowseSubjects =
    allowSubjects && authorized && !!actorID && referenceScopeCurrent;
  const subjectCatalog = useSubjectPage(referenceContext, {
    actorID,
    scopeID,
    query: search,
    revision: subjectRefresh,
    enabled: canBrowseSubjects && !subjectDialog && !!(menu || mention),
  });
  function ownsReferenceInteraction() {
    return (
      activeReferenceOwner.current === referenceOwner &&
      referenceContext.isCurrent() &&
      !session.editor.isDestroyed
    );
  }
  function openSubjectDialog(dialog: SubjectDialog) {
    if (ownsReferenceInteraction()) setOpenSubject(dialog);
  }
  function focusSubjectEditor() {
    if (ownsReferenceInteraction()) session.editor.commands.focus();
  }
  function openProjectLookup(
    query: string,
    range?: { from: number; to: number },
  ) {
    if (projectID && referenceScopeCurrent && ownsReferenceInteraction())
      setLookup({ query, seq: session.snapshot().localSeq, range });
  }
  function insertUnifiedSubject(subject: UnifiedSubject, inline: boolean) {
    if (!referenceScopeCurrent || !ownsReferenceInteraction()) return;
    const original = draft.references.find(
      (reference) => reference.id === subjectDialog?.replace,
    );
    const role = original?.role ?? subjectRole;
    if (!planning && !subjectSupported(subject, model, role)) {
      setError("当前模型不支持该主体的参考素材。");
      return;
    }
    const binding = unifiedSubjectBinding(subject, role);
    if (
      planning &&
      binding.source.kind === "subject" &&
      binding.source.media.some((pin) => pin.mediaKind === "audio")
    ) {
      setError("对话暂不支持含音频的主体，请选择其他主体。");
      return;
    }
    if (original) session.replaceReference(original.id, binding);
    else {
      const existing = draft.references.find(
        (reference) =>
          reference.source.kind === "subject" &&
          reference.source.sourceId === subject.id &&
          reference.source.sourceVersion === subject.version_id,
      );
      add(existing ?? binding, inline, subjectDialog?.range ?? mention?.range);
    }
    setOpenSubject(null);
    setMention(null);
    setMenu(false);
  }
  const mentionFrom = mention?.range.from;
  const shortcut = !!mention && mention.range.from === mention.range.to;
  useEffect(() => {
    if (!shortcut || !menu) return;
    const dismiss = () => {
      setMention(null);
      setMenu(false);
    };
    session.editor.on("update", dismiss);
    session.editor.on("selectionUpdate", dismiss);
    return () => {
      session.editor.off("update", dismiss);
      session.editor.off("selectionUpdate", dismiss);
    };
  }, [session, shortcut, menu]);
  const mentionAnchor = useMemo(
    () => ({
      current: {
        contextElement: session.editor.view.dom,
        getBoundingClientRect: () => {
          try {
            const from = mentionFrom ?? session.editor.state.selection.from;
            const rect = session.editor.view.coordsAtPos(from);
            return new DOMRect(
              rect.left,
              rect.top,
              1,
              Math.max(1, rect.bottom - rect.top),
            );
          } catch {
            return session.editor.view.dom.getBoundingClientRect();
          }
        },
      },
    }),
    [session, mentionFrom],
  );
  useEffect(() => {
    const changed = (
      value: {
        query: string;
        range: { from: number; to: number };
        index: number;
      } | null,
    ) => {
      setMention(value);
      if (value) {
        setAddOpen(false);
        setSourceKind(null);
        setSourceQuery("");
        setMenu(true);
        setSearch(value.query);
      } else setMenu(false);
    };
    session.editor.on("composerMention", changed);
    return () => {
      session.editor.off("composerMention", changed);
    };
  }, [session]);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const reveal = ({ referenceId }: { referenceId: string }) => {
      if (compact) {
        setDetailsID(referenceId);
        return;
      }
      const card = panel.current?.querySelector<HTMLElement>(
        `[data-reference-card="${CSS.escape(referenceId)}"]`,
      );
      card?.scrollIntoView({ block: "nearest" });
      card?.focus();
    };
    session.editor.on("composerReferenceSelected", reveal);
    return () => {
      session.editor.off("composerReferenceSelected", reveal);
    };
  }, [session, compact]);
  const roles = [
    ...new Set([
      ...(model?.input_roles?.filter((r) => r !== "prompt") ?? []),
      ...draft.references.map((r) => r.role),
      role,
    ]),
  ];
  function roleForKind(kind: string) {
    if (draft.mode === "avatar" || draft.mode === "motion") {
      return kind === "image"
        ? "character_image"
        : kind === "audio"
          ? "driving_audio"
          : "driving_video";
    }
    return `reference_${kind}`;
  }
  function add(
    binding: ReferenceBinding,
    inline = false,
    range = inline ? mention?.range : undefined,
  ) {
    try {
      session.insertReference(binding, inline, range);
      setMenu(false);
      setError("");
      if (inline) {
        setDetailsID(null);
        // A queued editor focus would dismiss the upload confirmation on the next frame.
        if (!directUpload || binding.source.kind !== "pending_upload")
          session.editor.commands.focus(undefined, { scrollIntoView: false });
      }
    } catch (e) {
      setError(String(e));
    }
  }
  async function addCanvasSource(
    source: CanvasReferenceSource | ThreadMedia,
    inline: boolean,
  ) {
    if (
      !source.assetID ||
      disabled ||
      sourceRequest.current ||
      !referenceContext.isCurrent()
    )
      return;
    const controller = new AbortController();
    const seq = session.snapshot().localSeq;
    const range = inline ? mention?.range : undefined;
    const connection = incomingSources?.find(
      (item) =>
        item.kind !== "text" &&
        item.nodeID === source.nodeID &&
        item.assetID === source.assetID &&
        (!("edgeID" in source) || item.edgeID === source.edgeID),
    );
    const { signal, isCurrent } = referenceContext.withSignal(
      controller.signal,
    );
    sourceRequest.current = controller;
    setSourceReading({ owner: referenceOwner, nodeID: source.nodeID });
    try {
      const preview =
        "revision" in source
          ? await readProjectMediaPreview(projectID, source.assetID, signal, {
              expected: source,
            }).catch((cause) => {
              throw new Error(resultReferenceError(cause));
            })
          : await getMediaPreview(
              { pid: projectID, asset_id: source.assetID },
              { signal },
            );
      if (!isCurrent() || session.editor.isDestroyed) return;
      if (
        preview.asset?.project_id !== projectID ||
        preview.asset.id !== source.assetID ||
        preview.asset.kind !== source.kind
      )
        throw new Error("参考素材范围不匹配，请重新选择。");
      if (session.snapshot().localSeq !== seq)
        throw new Error("正文已变化，请重新选择参考。");
      const latestSources =
        "revision" in source
          ? currentSources.current.results
          : connection
            ? currentSources.current.incomingSources
            : currentSources.current.canvasSources;
      if (
        !latestSources?.some(
          (item) =>
            item.nodeID === source.nodeID &&
            item.kind === source.kind &&
            item.assetID === source.assetID &&
            (!("revision" in source) ||
              ("revision" in item && source.revision === item.revision)) &&
            (!connection ||
              ("edgeID" in item && item.edgeID === connection.edgeID)),
        )
      )
        throw new Error("参考连接或来源已变化，请重新选择。");
      const binding = mediaBinding(preview.asset, roleForKind(source.kind));
      if (
        connection &&
        !session.snapshot().draft.labelState.allocations[connection.edgeID]
      )
        binding.id = connection.edgeID;
      add(binding, inline, range);
      setAddOpen(false);
      setSourceKind(null);
    } catch (error) {
      if (isCurrent() && !session.editor.isDestroyed)
        setError(
          error instanceof Error ? error.message : "参考来源暂时无法核验。",
        );
    } finally {
      if (sourceRequest.current === controller) {
        sourceRequest.current = null;
        if (!controller.signal.aborted) setSourceReading(null);
      }
    }
  }
  async function addCanvasSubject(
    source: CanvasSubjectReferenceSource,
    inline: boolean,
  ) {
    if (
      disabled ||
      !scopeID ||
      sourceRequest.current ||
      !referenceContext.isCurrent()
    )
      return;
    const controller = new AbortController();
    const seq = session.snapshot().localSeq;
    const { signal, isCurrent } = referenceContext.withSignal(
      controller.signal,
    );
    const range = inline ? mention?.range : undefined;
    sourceRequest.current = controller;
    setSourceReading({ owner: referenceOwner, nodeID: source.nodeID });
    try {
      const binding =
        source.source === "canvas_subject"
          ? localCanvasSubjectReference(
              await getCanvas({ id: source.canvasID }, { signal }),
              projectID,
              source.canvasID,
              source.nodeID,
              source.inputRevision,
            )
          : unifiedSubjectBinding(
              requireCanvasSubjectVersion(
                await getSubjectVersion(
                  { id: source.subjectID, version: source.versionID },
                  { signal },
                ),
                scopeID,
                { subject_id: source.subjectID, version_id: source.versionID },
              ),
            );
      if (!isCurrent() || session.editor.isDestroyed) return;
      if (session.snapshot().localSeq !== seq)
        throw new Error("正文已变化，请重新选择参考。");
      if (
        !currentSources.current.canvasSubjectSources?.some(
          (item) => JSON.stringify(item) === JSON.stringify(source),
        )
      )
        throw new Error("主体节点或版本已变化，请重新选择。");
      const existing = draft.references.find(
        (reference) =>
          reference.source.kind === binding.source.kind &&
          reference.source.kind !== "pending_upload" &&
          binding.source.kind !== "pending_upload" &&
          reference.source.sourceId === binding.source.sourceId &&
          reference.source.sourceVersion === binding.source.sourceVersion,
      );
      add(
        existing ??
          (draft.mode === "avatar" || draft.mode === "motion"
            ? { ...binding, role: "character_image" }
            : binding),
        inline,
        range,
      );
      setAddOpen(false);
      setSourceKind(null);
    } catch (cause) {
      if (isCurrent() && !session.editor.isDestroyed)
        setError(
          cause instanceof Error ? cause.message : "主体来源暂时无法核验。",
        );
    } finally {
      if (sourceRequest.current === controller) {
        sourceRequest.current = null;
        if (!controller.signal.aborted) setSourceReading(null);
      }
    }
  }
  function choose(file: File, replace?: ReferenceBinding, inline = false) {
    const error = validateUpload(file);
    if (error) {
      setError(error);
      return;
    }
    const kind = (
      allowDocuments && /\.(txt|docx|md)$/i.test(file.name)
        ? "document"
        : file.type.split("/")[0]
    ) as MediaKind;
    if (
      ![
        "image",
        "video",
        ...(!assistant && !planning ? ["audio"] : []),
        ...(allowDocuments ? ["document"] : []),
      ].includes(kind)
    ) {
      setError(
        allowDocuments
          ? assistant || planning
            ? "请选择图片、视频或TXT/DOCX/MD小说文档。"
            : "请选择图片、视频、音频或TXT/DOCX/MD小说文档。"
          : "请选择图片、视频或音频文件。",
      );
      return;
    }
    const pending: ReferenceBinding = {
      id: replace?.id ?? crypto.randomUUID(),
      order: 0,
      bindingGeneration: 1,
      mediaKind: kind,
      role: replace?.role ?? (compact ? roleForKind(kind) : role),
      source: {
        kind: "pending_upload",
        clientUploadId: crypto.randomUUID(),
        uploadAttemptId: crypto.randomUUID(),
      },
    };
    if (replace) {
      if (!session.replaceReference(replace.id, pending)) {
        setError("原位重选需保持相同媒体类型。");
        return;
      }
    } else add(pending, inline);
    setFiles((prev) => new Map(prev).set(pending.id, file));
    setReview(false);
    if (compact) {
      if (directUpload && inline && !replace) setConfirmFile(pending.id);
      setDetailsID(pending.id);
    }
  }
  const acceptFiles = useEffectEvent((values: File[]) => {
    if (!projectID) {
      onChooseProject?.();
      return;
    }
    if (!disabled) values.forEach((file) => choose(file, undefined, true));
  });
  useEffect(() => {
    const accept = (value: { files: File[] }) => acceptFiles(value.files);
    session.editor.on("composerFiles", accept);
    return () => {
      session.editor.off("composerFiles", accept);
    };
  }, [session]);
  const checkedUploads = useRef(new Set<string>());
  async function recoverUpload(ref: ReferenceBinding) {
    if (ref.source.kind !== "pending_upload") return;
    const current = session.snapshot();
    const ticket = {
      contextKey: current.contextKey,
      replicaId: current.replicaId,
      referenceId: ref.id,
      generation: ref.bindingGeneration,
      attempt: ref.source.uploadAttemptId,
    };
    try {
      const result = await resolvePromptUpload({
        pid: projectID,
        attempt: ticket.attempt,
      });
      if (
        result.found &&
        result.source &&
        result.media_kind === ref.mediaKind
      ) {
        session.resolveUpload(ticket, {
          kind: "media",
          sourceId: result.source.sourceId!,
          sourceVersion: result.source.sourceVersion!,
        });
      }
    } catch {
      setError("原上传结果暂时无法核验；保留占位，请重试查询或原位重选文件。");
    }
  }
  const recoverOnMount = useEffectEvent(recoverUpload);
  useEffect(() => {
    for (const ref of draft.references) {
      if (ref.source.kind !== "pending_upload") continue;
      const key = `${ref.id}:${ref.bindingGeneration}:${ref.source.uploadAttemptId}`;
      if (!checkedUploads.current.has(key)) {
        checkedUploads.current.add(key);
        void recoverOnMount(ref);
      }
    }
  }, [draft.references]);
  async function upload(id: string) {
    const snapshot = session.snapshot(),
      ref = snapshot.draft.references.find((r) => r.id === id),
      file = files.get(id);
    if (
      !review ||
      !file ||
      !ref ||
      ref.source.kind !== "pending_upload" ||
      uploading.includes(id)
    )
      return;
    const ticket = {
      contextKey: snapshot.contextKey,
      replicaId: snapshot.replicaId,
      referenceId: id,
      generation: ref.bindingGeneration,
      attempt: ref.source.uploadAttemptId,
    };
    setUploading((v) => [...v, id]);
    setError("");
    try {
      const result = await uploadMediaAsset(
        { pid: projectID },
        { local_review_confirmed: true },
        file,
        { headers: { "Idempotency-Key": ticket.attempt } },
      );
      if (result.asset?.project_id !== projectID)
        throw new Error("上传范围不匹配");
      rememberAsset(result.asset);
      const source = mediaBinding(result.asset, ref.role).source;
      if (session.resolveUpload(ticket, source)) {
        if (directUpload)
          setDetailsID((current) => (current === id ? null : current));
      } else setError("该上传所属引用已改变；结果保留在参考素材，可重新选择。");
      setFiles((prev) => {
        if (prev.get(id) !== file) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传结果未知，请重试原上传。");
    } finally {
      setUploading((v) => v.filter((x) => x !== id));
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        "glowloom-prompt-v1\n" + JSON.stringify(session.snapshot().draft),
      );
    } catch {
      setError("剪贴板不可用，请检查浏览器权限。");
    }
  }
  async function paste() {
    try {
      const seq = session.snapshot().localSeq;
      const text = await navigator.clipboard.readText();
      if (!text.startsWith("glowloom-prompt-v1\n"))
        throw new Error(
          "请使用站内“复制正文与引用”获取片段；普通文字可直接粘贴到正文。",
        );
      const fragment: unknown = JSON.parse(
        text.slice("glowloom-prompt-v1\n".length),
      );
      validatePromptDraft(fragment);
      try {
        await validatePromptFragment(
          { pid: projectID },
          draftRequest(fragment),
        );
      } catch {
        setUnavailablePaste(
          fragment.document.content
            .map((paragraph) =>
              (paragraph.content ?? [])
                .map((node) =>
                  node.type === "text"
                    ? node.text
                    : node.type === "hardBreak"
                      ? "\n"
                      : "[不可用引用]",
                )
                .join(""),
            )
            .join("\n"),
        );
        throw new Error(
          "引用未通过目标项目授权，可选择仅保留正文和不可用占位。素材需先明确导入目标项目。",
        );
      }
      if (!session.importFragment(fragment, seq))
        throw new Error("校验期间正文已变化，请重新粘贴；当前输入未被覆盖。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "引用未通过授权校验");
    }
  }
  const mentioned = new Set(
    draft.document.content.flatMap(
      (p) =>
        p.content?.flatMap((n) =>
          n.type === "reference" ? [n.attrs.referenceId] : [],
        ) ?? [],
    ),
  );
  function requestRemove(id: string) {
    if (mentioned.has(id)) setRemove(id);
    else session.removeReference(id);
  }
  useImperativeHandle(removalRef, () => requestRemove);
  const referenceActions = (
    <>
      {draft.references.some((r) => r.role === "first_frame") &&
        draft.references.some((r) => r.role === "last_frame") && (
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => {
              const current = session.snapshot();
              session.applyConversion(
                current.localSeq,
                current.draft.params,
                current.draft.references.map((ref) =>
                  ["first_frame", "last_frame"].includes(ref.role)
                    ? {
                        ...ref,
                        role:
                          ref.role === "first_frame"
                            ? "last_frame"
                            : "first_frame",
                        bindingGeneration: ref.bindingGeneration + 1,
                      }
                    : ref,
                ),
              );
            }}
          >
            交换首尾帧
          </Button>
        )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="ghost"
          disabled={!authorized}
          onClick={() => void copy()}
        >
          复制正文与引用
        </Button>
        <Button
          variant="ghost"
          disabled={disabled}
          onClick={() => void paste()}
        >
          粘贴站内引用
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => setMenu((v) => !v)}
        >
          ＠ 引用
        </Button>
        {(assistant || planning
          ? (["image", "video", "document"] as const)
          : (["image", "video", "audio"] as const)
        ).map((kind) => (
          <Button
            key={kind}
            variant="outline"
            disabled={disabled}
            onClick={() => setPicker({ kind })}
          >
            添加
            {kind === "image"
              ? "图片"
              : kind === "video"
                ? "视频"
                : kind === "document"
                  ? "小说文档"
                  : "音频"}
          </Button>
        ))}
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => openSubjectDialog({ kind: "library", inline: false })}
        >
          添加主体
        </Button>
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => referenceUploadInput.current?.click()}
          >
            上传参考
          </Button>
        </div>
      </div>
      <Field>
        <FieldLabel htmlFor={`${formFieldId}-field-2`}>
          <Typeset as="span">新参考角色</Typeset>
        </FieldLabel>
        <Select
          value={role}
          onValueChange={(selectedValue) => setRole(selectedValue)}
        >
          <SelectTrigger
            id={`${formFieldId}-field-2`}
            aria-label="新参考角色"
            className="w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {roles.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
    </>
  );
  const referenceMenu = (
    <div className="rounded border p-3" aria-label="引用候选">
      <Input
        placeholder="按编号查找引用"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        {draft.references
          .filter((r) => displayLabel(r.id).includes(search))
          .map((r) => (
            <Button key={r.id} variant="ghost" onClick={() => add(r, true)}>
              {displayLabel(r.id)}
            </Button>
          ))}
      </div>
      <Button
        variant="outline"
        onClick={() => {
          openProjectLookup(search, mention?.range);
          setMenu(false);
        }}
      >
        搜索项目素材与主体
      </Button>
      <Button
        variant="ghost"
        onClick={() => {
          setMenu(false);
          session.editor.commands.focus();
        }}
      >
        关闭候选
      </Button>
    </div>
  );
  // Only unassigned image and document files are plain attachments. Frame,
  // subject and voice slots retain their role-specific previews and labels.
  function fileChip(ref: ReferenceBinding) {
    const file = files.get(ref.id);
    if (
      !file ||
      ref.source.kind !== "pending_upload" ||
      (ref.role !== "reference_image" && ref.role !== "reference_document")
    )
      return null;
    const sending = uploading.includes(ref.id);
    return (
      <ComposerAttachmentChip
        attachment={{
          kind: ref.mediaKind === "image" ? "image" : "text",
          name: file.name,
          meta: sending ? "正在上传" : "待上传，草稿可保存",
          state: sending ? "uploading" : "pending",
        }}
      />
    );
  }
  const referenceCards = (
    <div className={cn("grid grid-cols-1 gap-2", !compact && "sm:grid-cols-2")}>
      {draft.references
        .filter((ref) => !compact || ref.id === detailsID)
        .map((ref) => (
          <article
            key={ref.id}
            data-reference-card={ref.id}
            tabIndex={-1}
            className="flex min-w-0 flex-col gap-3"
          >
            <div className="flex items-center justify-between">
              {!compact ? (
                <Typeset as="strong">{displayLabel(ref.id)}</Typeset>
              ) : null}
              <Typeset as="span" variant="caption">
                {mentioned.has(ref.id) ? "已提及" : "全局参考"}
              </Typeset>
            </div>
            {authorized && ref.source.kind === "media" && (
              <div
                className={cn(
                  "relative overflow-hidden rounded-md bg-muted",
                  ref.mediaKind === "audio"
                    ? "flex min-h-14 items-center px-2 [&_audio]:w-full"
                    : "aspect-video",
                )}
              >
                <ProjectMediaPreview
                  projectID={projectID}
                  id={ref.source.sourceId}
                  kind={ref.mediaKind}
                  fit="contain"
                  interactive
                />
              </div>
            )}
            {authorized &&
              (ref.source.kind === "subject" ||
                ref.source.kind === "canvas_subject") && (
                <Typeset variant="body">
                  {ref.source.description} · {ref.source.media.length} 个素材
                </Typeset>
              )}
            {!authorized && ref.source.kind !== "pending_upload" && (
              <Typeset variant="body">来源待核验；确认权限前隐藏内容。</Typeset>
            )}
            <Select
              disabled={disabled}
              value={ref.role}
              onValueChange={(selectedValue) =>
                session.replaceReference(ref.id, {
                  ...ref,
                  role: selectedValue,
                })
              }
            >
              <SelectTrigger
                aria-label={`${displayLabel(ref.id)}角色`}
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {roles.map((r) => (
                    <SelectItem key={r} value={r}>
                      {referenceRoleLabel(r)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {ref.source.kind === "pending_upload" && (
              <div className="space-y-2 text-sm">
                {fileChip(ref) ?? (
                  <Typeset>
                    {files.has(ref.id)
                      ? "待上传，草稿可保存"
                      : "请原位重选文件，引用编号会保留"}
                  </Typeset>
                )}
                <Button
                  disabled={disabled}
                  variant="ghost"
                  onClick={() => void recoverUpload(ref)}
                >
                  查询原上传结果
                </Button>
                <Input
                  aria-label={`重选${displayLabel(ref.id)}`}
                  type="file"
                  accept={
                    ref.mediaKind === "document"
                      ? ".txt,.docx,.md"
                      : `${ref.mediaKind}/*`
                  }
                  disabled={disabled}
                  onChange={(e) => {
                    if (e.target.files?.[0]) choose(e.target.files[0], ref);
                  }}
                />
                <Button
                  disabled={
                    disabled ||
                    !review ||
                    !files.has(ref.id) ||
                    uploading.includes(ref.id)
                  }
                  onClick={() => void upload(ref.id)}
                >
                  {uploading.includes(ref.id) ? "上传中…" : "上传 / 重试原请求"}
                </Button>
              </div>
            )}
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => add(ref, true)}
              >
                提及
              </Button>
              {mentioned.has(ref.id) && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    let target: number | undefined;
                    session.editor.state.doc.descendants((node, position) => {
                      if (
                        target === undefined &&
                        node.type.name === "reference" &&
                        node.attrs.referenceId === ref.id
                      )
                        target = position;
                    });
                    if (target !== undefined)
                      session.editor
                        .chain()
                        .focus()
                        .setNodeSelection(target)
                        .scrollIntoView()
                        .run();
                  }}
                >
                  定位正文
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || ref.order === 0}
                onClick={() => session.reorderReference(ref.id, -1)}
              >
                前移
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || ref.order === draft.references.length - 1}
                onClick={() => session.reorderReference(ref.id, 1)}
              >
                后移
              </Button>
              {(ref.source.kind === "subject" ||
                ref.source.kind === "canvas_subject") && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    openSubjectDialog({
                      kind: "library",
                      inline: false,
                      replace: ref.id,
                    })
                  }
                >
                  更新 / 替换主体版本
                </Button>
              )}
              {ref.source.kind !== "subject" &&
                ref.source.kind !== "canvas_subject" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() =>
                      setPicker({ kind: ref.mediaKind, replace: ref.id })
                    }
                  >
                    替换
                  </Button>
                )}
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => setRemove(ref.id)}
              >
                移除
              </Button>
            </div>
          </article>
        ))}
    </div>
  );
  const uploadConsent = draft.references.some(
    (ref) => ref.source.kind === "pending_upload",
  ) ? (
    <Field orientation="horizontal">
      <Checkbox
        id={`${formFieldId}-field-3`}

        checked={review}
        onCheckedChange={(e) => setReview(e === true)}
      />
      <FieldLabel htmlFor={`${formFieldId}-field-3`}>
        <Typeset as="span">我已确认这些素材可以用于本次创作</Typeset>
      </FieldLabel>
    </Field>
  ) : null;
  const kinds = [
    { kind: "image" as const, label: "图片", icon: ImageIcon },
    { kind: "video" as const, label: "视频", icon: Video },
    ...(!assistant && !planning
      ? [{ kind: "audio" as const, label: "音频", icon: AudioLines }]
      : []),
    ...(allowDocuments
      ? [{ kind: "document" as const, label: "小说文档", icon: FileText }]
      : []),
  ];
  const matchingReferences = draft.references.filter((ref) =>
    displayLabel(ref.id).includes(search),
  );
  const canvasPicker =
    canvasLayout &&
    !directUpload &&
    !frameSlots?.length &&
    onStartReferenceSelection;
  const compactMenu = (inline: boolean) => (
    <Command
      className="h-auto"
      shouldFilter={false}
      value={
        inline && mention ? matchingReferences[mention.index]?.id : undefined
      }
    >
      {inline && mention ? (
        <Typeset variant="caption" className="px-2 py-1">
          @{search || "引用参考"}
        </Typeset>
      ) : (
        <CommandInput
          aria-label="搜索参考"
          placeholder="搜索参考…"
          value={sourceQuery}
          onValueChange={setSourceQuery}
        />
      )}
      <CommandList className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height)_-_3rem))] min-h-0">
        <CommandEmpty>暂无可用参考</CommandEmpty>
        {!projectID ? (
          <CommandGroup heading="当前空间">
            <CommandItem
              value="subject"
              disabled={!authorized}
              onSelect={() => {
                openSubjectDialog({ kind: "library", inline });
                setAddOpen(false);
                setMenu(false);
              }}
            >
              <UserRound />
              添加主体
            </CommandItem>
            {onChooseProject ? (
              <CommandItem
                value="choose-project"
                onSelect={() => {
                  setAddOpen(false);
                  onChooseProject();
                }}
              >
                <FolderOpen />
                选择项目后添加项目素材
              </CommandItem>
            ) : null}
          </CommandGroup>
        ) : sourceKind ? (
          <CommandGroup>
            <CommandItem value="back" onSelect={() => setSourceKind(null)}>
              <ArrowLeft />
              返回
            </CommandItem>
          </CommandGroup>
        ) : null}
        {!sourceKind && draft.references.length ? (
          <CommandGroup heading="本次参考">
            {draft.references
              .filter((ref) =>
                displayLabel(ref.id).includes(inline ? search : sourceQuery),
              )
              .map((ref) => (
                <CommandItem
                  key={ref.id}
                  value={ref.id}
                  onSelect={() => {
                    if (assistant) setDetailsID(ref.id);
                    else add(ref, true);
                    setAddOpen(false);
                  }}
                >
                  {ref.mediaKind === "video" ? (
                    <Video />
                  ) : ref.mediaKind === "audio" ? (
                    <AudioLines />
                  ) : (
                    <ImageIcon />
                  )}
                  {displayLabel(ref.id)}
                </CommandItem>
              ))}
          </CommandGroup>
        ) : null}
        {!projectID ? null : sourceKind === "canvas" ? (
          <CommandGroup heading="当前画布">
            {canvasSubjectSources
              ?.filter((source) => source.title.includes(sourceQuery))
              .map((source) => (
                <CommandItem
                  key={source.nodeID}
                  value={source.nodeID}
                  disabled={!!readingSource}
                  onSelect={() => void addCanvasSubject(source, inline)}
                >
                  <UserRound />
                  <Typeset as="span" className="truncate">
                    {source.title}
                  </Typeset>
                  {readingSource === source.nodeID && (
                    <Typeset as="span" className="ml-auto">
                      正在核验…
                    </Typeset>
                  )}
                </CommandItem>
              ))}

            {canvasSources
              ?.filter((source) => source.title.includes(sourceQuery))
              .map((source) => (
                <CommandItem
                  key={source.nodeID}
                  value={source.nodeID}
                  disabled={!source.assetID || !!readingSource}
                  onSelect={() => void addCanvasSource(source, inline)}
                >
                  {source.kind === "video" ? (
                    <Video />
                  ) : source.kind === "audio" ? (
                    <AudioLines />
                  ) : (
                    <ImageIcon />
                  )}
                  <Typeset as="span" className="truncate">
                    {source.title}
                  </Typeset>
                  {!source.assetID ? (
                    <Typeset as="span" variant="caption" className="ml-auto">
                      内容为空
                    </Typeset>
                  ) : readingSource === source.nodeID ? (
                    <Typeset as="span" className="ml-auto">
                      正在核验…
                    </Typeset>
                  ) : null}
                </CommandItem>
              ))}
          </CommandGroup>
        ) : sourceKind === "library" ? (
          <CommandGroup heading="素材类型">
            {kinds.map(({ kind, label, icon: Icon }) => (
              <CommandItem
                key={kind}
                value={kind}
                onSelect={() => {
                  setPicker({ kind, inline });
                  setAddOpen(false);
                  setMenu(false);
                }}
              >
                <Icon />
                {label}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : (
          <>
            <CommandSeparator />
            <CommandGroup heading="添加参考">
              {canvasSources ? (
                <CommandItem
                  value="canvas"
                  onSelect={() => setSourceKind("canvas")}
                >
                  <Scan />
                  从画布选择
                </CommandItem>
              ) : null}
              <CommandItem
                value="library"
                onSelect={() => setSourceKind("library")}
              >
                <FolderOpen />
                从参考素材添加
              </CommandItem>
              <CommandItem
                value="upload"
                onSelect={() => {
                  setAddOpen(false);
                  setMenu(false);
                  inlineSource.current = inline;
                  referenceUploadInput.current?.click();
                }}
              >
                <Upload />
                上传参考内容
              </CommandItem>
              <CommandItem
                value="subject"
                onSelect={() => {
                  openSubjectDialog({ kind: "library", inline });
                  setAddOpen(false);
                  setMenu(false);
                }}
              >
                <UserRound />
                添加主体
              </CommandItem>
              <CommandItem
                value="search"
                onSelect={() => {
                  openProjectLookup(
                    inline ? search : sourceQuery,
                    inline ? mention?.range : undefined,
                  );
                  setMenu(false);
                  setAddOpen(false);
                }}
              >
                <Search />
                搜索项目素材与主体
              </CommandItem>
            </CommandGroup>
            {!inline ? (
              <CommandGroup heading="更多操作">
                {canvasActions?.map(({ label, icon: Icon, onSelect }) => (
                  <CommandItem
                    key={label}
                    value={label}
                    disabled={disabled}
                    onSelect={() => {
                      canvasActionOwnsFocus.current = true;
                      setAddOpen(false);
                      onSelect();
                    }}
                  >
                    <Icon />
                    {label}
                  </CommandItem>
                ))}
                <CommandItem
                  value="copy"
                  disabled={!authorized}
                  onSelect={() => {
                    void copy();
                    setAddOpen(false);
                  }}
                >
                  <Copy />
                  复制正文与引用
                </CommandItem>
                <CommandItem
                  value="paste"
                  onSelect={() => {
                    void paste();
                    setAddOpen(false);
                  }}
                >
                  <ClipboardPaste />
                  粘贴站内引用
                </CommandItem>
              </CommandGroup>
            ) : null}
          </>
        )}
      </CommandList>
    </Command>
  );
  const subjectModelIssue =
    !planning && unifiedSubjectModelIssue(draft.references, model);
  return (
    <TooltipProvider>
      {compact && (
        <InlineReferences
          canvasMentions={canvasMentions}
          session={session}
          draft={draft}
          projectID={projectID}
          scopeID={scopeID}
          authorized={authorized && referenceScopeCurrent}
          names={names}
          files={files}
          onDetails={setDetailsID}
        />
      )}
      <Popover
        open={compact && menu}
        onOpenChange={(open) => {
          if (!open && shortcut) setMention(null);
          setMenu(open);
        }}
      >
        <section
          ref={panel}
          data-canvas-reference-layout={canvasLayout || undefined}
          aria-label="参考素材"
          className={cn(
            "flex w-full min-w-0 flex-col gap-3",
            compact && "gap-0",
            compact &&
              home &&
              !assistant &&
              (inline ? "w-auto shrink-0" : "w-16"),
            assistant && "canvas-assistant-reference",
          )}
        >
          <Typeset
            className={cn(
              "text-xs text-muted-foreground",
              compact && "sr-only",
            )}
          >
            {incomingSources?.length
              ? `已连接 ${incomingSources.length} 项 · `
              : ""}
            本次参考{" "}
            {draft.references.length +
              new Set([
                ...(extraCanvasNodes ?? []).map((n) => n.id),
                ...draft.document.content.flatMap(
                  (p) =>
                    p.content?.flatMap((n) =>
                      n.type === "canvasNode" ? [n.attrs.nodeID] : [],
                    ) ?? [],
                ),
              ]).size}{" "}
            项 · 正文提及{" "}
            {draft.document.content.reduce(
              (count, p) =>
                count +
                (p.content?.filter(
                  (n) => n.type === "reference" || n.type === "canvasNode",
                ).length ?? 0),
              0,
            )}{" "}
            处
          </Typeset>
          {compact ? (
            <>
              <PopoverAnchor virtualRef={mentionAnchor} />
              {home && !assistant ? (
                <div ref={referenceStackAnchor}>
                  <ReferenceStack
                    inline={inline}
                    disabled={disabled}
                    entries={draft.references
                      .filter((ref) => !directUpload || !mentioned.has(ref.id))
                      .map((ref) => {
                        const subject = unifiedReferencePreview(ref);
                        const file =
                          ref.source.kind === "pending_upload"
                            ? files.get(ref.id)
                            : undefined;
                        return {
                          id: ref.id,
                          label: file?.name ?? displayLabel(ref.id),
                          ...(ref.source.kind === "pending_upload"
                            ? {
                                status: uploading.includes(ref.id)
                                  ? "正在上传"
                                  : "待上传",
                              }
                            : {}),
                          preview:
                            file && ref.mediaKind === "image" ? (
                              <LocalImage file={file} />
                            ) : authorized && subject ? (
                              <UnifiedSubjectMedia
                                scopeID={scopeID}
                                media={subject}
                                label={displayLabel(ref.id)}
                              />
                            ) : authorized &&
                              ref.source.kind === "media" &&
                              ref.mediaKind !== "audio" ? (
                              <ProjectMediaPreview
                                projectID={projectID}
                                id={ref.source.sourceId}
                                kind={ref.mediaKind}
                                compact
                              />
                            ) : (
                              <ImageIcon className="m-auto mt-5 size-4" />
                            ),
                        };
                      })}
                    onAdd={() => {
                      if ((!projectID || !authorized) && onChooseProject)
                        onChooseProject();
                      else if (directUpload) {
                        inlineSource.current = true;
                        referenceUploadInput.current?.click();
                      } else setAddOpen(true);
                    }}
                    onSelect={setDetailsID}
                    onRemove={requestRemove}
                  />
                </div>
              ) : null}
              <ReferenceRow
                scroll={!!incomingSources}
                className={
                  home && !assistant
                    ? "sr-only"
                    : assistant
                      ? "flex items-center"
                      : cn(
                          "flex min-w-0 items-center gap-3 pb-1",
                          incomingSources
                            ? canvasLayout
                              ? "min-h-12 w-max min-w-full pb-0"
                              : "min-h-16 w-max"
                            : "w-full overflow-x-auto",
                        )
                }
                aria-label="参考内容"
                aria-hidden={(home && !assistant) || undefined}
                inert={(home && !assistant) || undefined}
              >
                {frameSlots
                  ?.filter(
                    (role) =>
                      !draft.references.some((ref) => ref.role === role),
                  )
                  .map((role) => (
                    <ReferenceRoleSlot
                      key={role}
                      role={role}
                      disabled={disabled}
                      onClick={() => setPicker({ kind: "image", role })}
                    />
                  ))}
                {(draft.mode === "avatar" || draft.mode === "motion") &&
                  (
                    [
                      "image",
                      draft.mode === "avatar" ? "audio" : "video",
                    ] as const
                  ).map((kind) => {
                    const inputRole =
                      kind === "image"
                        ? "character_image"
                        : kind === "audio"
                          ? "driving_audio"
                          : "driving_video";
                    if (draft.references.some((ref) => ref.role === inputRole))
                      return null;
                    return (
                      <ReferenceRoleSlot
                        key={kind}
                        role={inputRole}
                        disabled={disabled}
                        onClick={() => {
                          if (!projectID) onChooseProject?.();
                          else setPicker({ kind, role: inputRole });
                        }}
                      />
                    );
                  })}
                {draft.references.map((ref) => {
                  const Icon =
                    ref.source.kind === "subject" ||
                    ref.source.kind === "canvas_subject"
                      ? UserRound
                      : ref.mediaKind === "video"
                        ? Video
                        : ref.mediaKind === "audio"
                          ? AudioLines
                          : ImageIcon;
                  const linked = incomingSources?.some(
                    (source) => source.edgeID === ref.id,
                  );
                  const subjectPreview = unifiedReferencePreview(ref);
                  const attachment = confirmFile === ref.id && fileChip(ref);
                  return (
                    <Popover
                      key={ref.id}
                      open={detailsID === ref.id}
                      onOpenChange={(open) => {
                        setDetailsID(open ? ref.id : null);
                        if (!open) setConfirmFile(null);
                      }}
                    >
                      {home && !assistant ? (
                        <PopoverAnchor virtualRef={stackAnchor} />
                      ) : null}
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="secondary"
                          data-variant="reference"
                          size="default"
                          data-size="reference"
                          className={cn(
                            "h-16 w-12",
                            assistant ? "sr-only" : referenceTileClass,
                          )}
                          aria-label={`查看${displayLabel(ref.id)}详情`}
                          tabIndex={assistant ? -1 : undefined}
                        >
                          <ReferenceThumbnail className="absolute inset-0">
                            {authorized && subjectPreview && !home ? (
                              <UnifiedSubjectMedia
                                scopeID={scopeID}
                                media={subjectPreview}
                                label={displayLabel(ref.id)}
                              />
                            ) : authorized &&
                              !home &&
                              ref.source.kind === "media" &&
                              ref.mediaKind !== "audio" ? (
                              <ProjectMediaPreview
                                projectID={projectID}
                                id={ref.source.sourceId}
                                kind={ref.mediaKind}
                                compact
                              />
                            ) : (
                              <Icon
                                data-icon="inline-start"
                                className="-translate-y-2"
                              />
                            )}
                          </ReferenceThumbnail>
                          <ReferenceTileLabel>
                            {ref.source.kind === "pending_upload"
                              ? "待上传"
                              : displayLabel(ref.id)}
                          </ReferenceTileLabel>
                          {linked ? (
                            <Badge
                              variant="secondary"
                              className="absolute top-0 right-0 p-0.5"
                              aria-label="已连接"
                            >
                              <Link2 data-icon="inline-start" />
                            </Badge>
                          ) : null}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent
                        data-canvas-no-zoom={assistant || undefined}
                        data-canvas-shortcuts-ignore={assistant || undefined}
                        side="top"
                        align="start"
                        collisionPadding={16}
                        className={referencePopoverClass}
                        aria-label="参考详情"
                        onClick={(event) => event.stopPropagation()}
                        onCloseAutoFocus={(event) => {
                          if (directUpload) {
                            event.preventDefault();
                            if (!session.editor.isDestroyed)
                              session.editor.view.focus();
                            return;
                          }
                          if (home && !assistant) {
                            event.preventDefault();
                            referenceStackAnchor.current
                              ?.querySelector<HTMLButtonElement>("button")
                              ?.focus();
                            return;
                          }
                          if (
                            !session
                              .snapshot()
                              .draft.references.some(
                                (item) => item.id === ref.id,
                              )
                          ) {
                            event.preventDefault();
                            session.editor.commands.focus();
                          }
                        }}
                      >
                        <PopoverHeader>
                          <PopoverTitle>
                            <Typeset as="span" className="min-w-0 truncate">
                              {attachment
                                ? "确认上传素材"
                                : ref.source.kind === "pending_upload"
                                  ? (files.get(ref.id)?.name ??
                                    displayLabel(ref.id))
                                  : displayLabel(ref.id)}
                            </Typeset>
                            {linked ? (
                              <Badge variant="secondary" className="ml-2">
                                <Link2 data-icon="inline-start" />
                                已连接
                              </Badge>
                            ) : null}
                          </PopoverTitle>
                        </PopoverHeader>
                        {confirmFile === ref.id &&
                        ref.source.kind === "pending_upload" &&
                        files.has(ref.id) ? (
                          <>
                            {attachment}
                            {uploadConsent}
                            <Button
                              type="button"
                              disabled={
                                disabled ||
                                !review ||
                                uploading.includes(ref.id)
                              }
                              onClick={() => void upload(ref.id)}
                            >
                              {uploading.includes(ref.id)
                                ? "正在上传"
                                : "上传文件"}
                            </Button>
                          </>
                        ) : (
                          <>
                            {referenceCards}
                            {uploadConsent}
                          </>
                        )}
                      </PopoverContent>
                    </Popover>
                  );
                })}
                {incomingSources
                  ?.filter(
                    (source) =>
                      source.kind === "text" ||
                      !draft.references.some(
                        (ref) =>
                          ref.source.kind === "media" &&
                          ref.source.sourceId === source.assetID &&
                          ref.mediaKind === source.kind,
                      ),
                  )
                  .map((source) => (
                    <div
                      className="group/connection relative shrink-0"
                      key={
                        source.kind === "text"
                          ? source.edgeID
                          : `${source.edgeID}:${source.assetID ?? ""}`
                      }
                    >
                      <ConnectedReference
                        source={source}
                        projectID={projectID}
                        authorized={authorized}
                        disabled={disabled || !!readingSource}
                        onAdd={addCanvasSource}
                      />
                      {onDisconnect && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="icon-xs"
                          className="absolute top-0 right-0 z-10 size-5 rounded-full md:opacity-0 md:group-hover/connection:opacity-100 md:focus-visible:opacity-100"
                          disabled={disabled}
                          aria-label={`断开${source.title}`}
                          onClick={() =>
                            setError(
                              onDisconnect(source.edgeID)
                                ? ""
                                : "暂时无法断开，请完成当前输入后重试",
                            )
                          }
                        >
                          <X />
                        </Button>
                      )}
                    </div>
                  ))}
                {canvasPicker && (
                  <CanvasReferenceMenu
                    triggerRef={canvasAddButton}
                    image={canvasImage}
                    disabled={disabled || !projectID || !referenceCurrent}
                    onUpload={() => {
                      inlineSource.current = false;
                      referenceUploadInput.current?.click();
                    }}
                    onLibrary={() =>
                      setPicker({ kind: "image", fromCanvasMenu: true })
                    }
                    onCanvas={canvasPicker}
                  />
                )}
                {!directUpload && !frameSlots?.length && (
                  <Popover
                    open={addOpen}
                    onOpenChange={(open) => {
                      setAddOpen(open);
                      setSourceKind(null);
                      setSourceQuery("");
                    }}
                  >
                    {home && !assistant ? (
                      <PopoverAnchor virtualRef={stackAnchor} />
                    ) : null}
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant={
                          assistant || canvasPicker ? "ghost" : "secondary"
                        }
                        size={
                          canvasPicker
                            ? "icon-xs"
                            : assistant
                              ? "icon-sm"
                              : "default"
                        }
                        className={
                          canvasPicker
                            ? "-mt-1.5 ml-auto shrink-0 self-start text-muted-foreground"
                            : undefined
                        }
                        data-variant={
                          assistant || canvasPicker ? undefined : "reference"
                        }
                        data-size={
                          assistant || canvasPicker ? undefined : "reference"
                        }
                        disabled={disabled}
                        data-reference-add={canvasPicker ? undefined : ""}
                        title={
                          canvasActions?.length
                            ? [
                                canvasPicker ? "更多参考操作" : "添加参考",
                                ...canvasActions.map(({ label }) => label),
                              ].join("、")
                            : undefined
                        }
                        aria-label={
                          assistant
                            ? "从本地、画布或资产库添加"
                            : canvasPicker
                              ? "更多参考操作"
                              : "添加参考"
                        }
                      >
                        {canvasPicker ? <Ellipsis /> : <Plus />}
                        {assistant && draft.references.length > 0 ? (
                          <span className="canvas-assistant-reference-count">
                            {draft.references.length}
                          </span>
                        ) : null}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      data-canvas-no-zoom={assistant || undefined}
                      data-canvas-shortcuts-ignore={assistant || undefined}
                      side="top"
                      align="start"
                      collisionPadding={16}
                      sideOffset={8}
                      className="max-h-(--radix-popover-content-available-height) w-72 max-w-[calc(100vw-32px)] overflow-hidden p-0"
                      aria-label="添加参考素材"
                      onClick={(event) => event.stopPropagation()}
                      onCloseAutoFocus={(event) => {
                        // Radix restores focus after the next menu or editor has opened.
                        if (canvasActionOwnsFocus.current) {
                          canvasActionOwnsFocus.current = false;
                          event.preventDefault();
                          return;
                        }
                        if (home && !assistant) {
                          event.preventDefault();
                          referenceStackAnchor.current
                            ?.querySelector<HTMLButtonElement>("button")
                            ?.focus();
                        } else if (menu || session.editor.isFocused)
                          event.preventDefault();
                      }}
                    >
                      {compactMenu(false)}
                    </PopoverContent>
                  </Popover>
                )}
              </ReferenceRow>
            </>
          ) : (
            referenceActions
          )}
          {menu &&
            (compact ? (
              <PopoverContent
                data-canvas-no-zoom={!!canvasMentions || assistant || undefined}
                data-canvas-shortcuts-ignore={
                  !!canvasMentions || assistant || undefined
                }
                data-canvas-mention-menu={canvasMentions ? "" : undefined}
                side={incomingSources || canvasMentions ? "top" : "bottom"}
                align={incomingSources || canvasMentions ? "center" : "start"}
                sideOffset={8}
                collisionPadding={16}
                className="max-h-(--radix-popover-content-available-height) w-60 overflow-visible p-0"
                aria-label="引用候选"
                onClick={(event) => event.stopPropagation()}
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  session.editor.view.focus();
                }}
                onCloseAutoFocus={(event) => event.preventDefault()}
                onInteractOutside={(event) => {
                  if (session.editor.view.dom.contains(event.target as Node))
                    event.preventDefault();
                }}
              >
                <ReferenceMentionMenu
                  results={results}
                  planning={planning}
                  planningIssue={planningIssue}
                  onPickMedia={
                    planning && authorized && projectID
                      ? () => {
                          setPicker({
                            kind: "image",
                            inline: true,
                            range: mention?.range,
                          });
                          setMenu(false);
                        }
                      : undefined
                  }
                  scopeID={scopeID}
                  session={session}
                  draft={draft}
                  textMentions={
                    authorized && mention && textMentions
                      ? textMentions(search)
                      : undefined
                  }
                  onTextMention={
                    mention && authorized && textMentions
                      ? (text) => {
                          if (
                            disabled ||
                            session.composing ||
                            session.editor.isDestroyed ||
                            !session.editor.isEditable
                          )
                            return;
                          const { from, to } = mention.range;
                          const { doc, selection } = session.editor.state;
                          if (
                            selection.to !== to ||
                            to > doc.content.size ||
                            (from !== to &&
                              doc.textBetween(from, to) !== "@" + search)
                          )
                            return;
                          if (
                            session.editor
                              .chain()
                              .focus()
                              .insertContentAt(
                                { from, to },
                                { type: "text", text: text + " " },
                              )
                              .run()
                          ) {
                            setMenu(false);
                            setMention(null);
                          }
                        }
                      : undefined
                  }
                  canvasNodes={canvasMentions?.nodes}
                  selectedNodes={extraCanvasNodes}
                  onCanvasNode={
                    canvasMentions && authorized && mention
                      ? (node) => {
                          const inserted = session.editor
                            .chain()
                            .focus()
                            .insertContentAt(mention.range, {
                              type: "canvasNode",
                              attrs: {
                                canvasID: canvasMentions.canvasID,
                                nodeID: node.id,
                                title: node.title,
                                version: node.version ?? null,
                              },
                            })
                            .run();
                          if (inserted) setMenu(false);
                        }
                      : undefined
                  }
                  canvas={incomingSources !== undefined}
                  projectID={authorized ? projectID : undefined}
                  onMotion={
                    onMotion &&
                    (() => {
                      setMenu(false);
                      onMotion();
                    })
                  }
                  sources={
                    incomingSources?.filter(
                      (source) => source.kind !== "text",
                    ) ?? canvasSources
                  }
                  query={mention ? search : ""}
                  busy={!!readingSource}
                  disabled={disabled}
                  files={files}
                  names={names}
                  allowSubjects={allowSubjects}
                  model={model}
                  subjectCandidates={
                    canBrowseSubjects
                      ? subjectCatalog.page?.items.filter((subject) =>
                          planning
                            ? !subject.voice &&
                              [subject.primary, ...subject.references].every(
                                (media) => media.kind !== "audio",
                              )
                            : subjectSupported(subject, model, subjectRole),
                        )
                      : []
                  }
                  subjectLoading={subjectCatalog.loading}
                  subjectError={
                    subjectCatalog.failure
                      ? subjectError(subjectCatalog.failure.cause)
                      : ""
                  }
                  onSubject={
                    canBrowseSubjects
                      ? (subject) => insertUnifiedSubject(subject, true)
                      : undefined
                  }
                  onCreateSubject={
                    canBrowseSubjects
                      ? () => {
                          openSubjectDialog({
                            kind: "create",
                            inline: true,
                            range: mention?.range,
                          });
                          setMention(null);
                          setMenu(false);
                        }
                      : undefined
                  }
                  onBrowseSubjects={
                    canBrowseSubjects
                      ? () => {
                          openSubjectDialog({
                            kind: "library",
                            inline: true,
                            range: mention?.range,
                          });
                          setMention(null);
                          setMenu(false);
                        }
                      : undefined
                  }
                  onReference={(ref) => add(ref, true)}
                  onSource={(source) => void addCanvasSource(source, true)}
                />
              </PopoverContent>
            ) : (
              referenceMenu
            ))}
          {lookup && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open && ownsReferenceInteraction()) setLookup(null);
              }}
            >
              <DialogContent
                aria-describedby={undefined}
                className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (ownsReferenceInteraction()) session.editor.view.focus();
                }}
              >
                <DialogTitle>选择项目参考</DialogTitle>

                <ReferenceSearch
                  planning={planning}
                  context={referenceContext}
                  projectID={projectID}
                  initialQuery={lookup.query}
                  onClose={() => {
                    if (!ownsReferenceInteraction()) return;
                    session.editor.commands.scrollIntoView();
                    setLookup(null);
                  }}
                  onSelect={(candidates) => {
                    if (!ownsReferenceInteraction()) return;
                    if (session.snapshot().localSeq !== lookup.seq) {
                      setError("检索期间草稿已变化，请重新打开候选后插入。");
                      setLookup(null);
                      return;
                    }
                    try {
                      const bindings = candidates.map((candidate) =>
                        candidate.media
                          ? mediaBinding(
                              candidate.media,
                              compact
                                ? roleForKind(candidate.media.kind ?? "image")
                                : role,
                            )
                          : subjectBinding(
                              candidate.subject!,
                              compact
                                ? draft.mode === "avatar" ||
                                  draft.mode === "motion"
                                  ? "character_image"
                                  : "subject"
                                : role,
                            ),
                      );
                      session.insertReferences(bindings, lookup.range);
                      candidates.forEach((c) => {
                        if (c.media) rememberAsset(c.media);
                      });
                      session.editor.commands.scrollIntoView();
                      setError("");
                      setLookup(null);
                    } catch (e) {
                      setError(String(e));
                    }
                  }}
                />
              </DialogContent>
            </Dialog>
          )}
          {!compact ? (
            <>
              {referenceCards}
              {uploadConsent}
            </>
          ) : null}
          <Input
            ref={referenceUploadInput}
            aria-label="上传参考文件"
            type="file"
            accept={
              canvasPicker && canvasImage
                ? "image/*"
                : assistant || planning
                  ? "image/*,video/*,.txt,.docx,.md"
                  : allowDocuments
                    ? "image/*,video/*,audio/*,.txt,.docx,.md"
                    : "image/*,video/*,audio/*"
            }
            className="hidden"
            disabled={disabled}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) choose(file, undefined, inlineSource.current);
              e.target.value = "";
            }}
          />
          {error && <FeedbackToast message={error} />}
          {subjectModelIssue && (
            <FeedbackToast tone="warning" message={subjectModelIssue} />
          )}
          {unavailablePaste !== null && (
            <div className="rounded border p-3">
              <Typeset>
                无法访问的引用将转为“[不可用引用]”文字，不携带素材身份、地址或主体描述。
              </Typeset>
              <Button
                disabled={disabled}
                onClick={() => {
                  session.editor.commands.insertContent(
                    unavailablePaste.split("\n").map((text) => ({
                      type: "paragraph",
                      content: text ? [{ type: "text", text }] : [],
                    })),
                  );
                  setUnavailablePaste(null);
                }}
              >
                仅粘贴文字与不可用占位
              </Button>
              <Button variant="ghost" onClick={() => setUnavailablePaste(null)}>
                取消粘贴
              </Button>
            </div>
          )}
          {picker && (
            <ProjectMediaPicker
              projectID={projectID}
              kind={picker.kind}
              restrictKind={!!picker.role}
              allowedKinds={planning ? planningKinds : undefined}
              allowDocuments={allowDocuments}
              onClose={() => setPicker(null)}
              onCloseAutoFocus={(event) => {
                if (
                  !picker.fromCanvasMenu ||
                  !canvasAddButton.current?.isConnected
                )
                  return;
                event.preventDefault();
                canvasAddButton.current.focus({ preventScroll: true });
              }}
              onSelect={(asset) => {
                try {
                  if (picker.role && asset.kind !== picker.kind)
                    throw new Error(
                      `请为${referenceRoleLabel(picker.role)}选择匹配的素材。`,
                    );
                  if (
                    picker.role &&
                    session
                      .snapshot()
                      .draft.references.some((ref) => ref.role === picker.role)
                  )
                    throw new Error(
                      `${referenceRoleLabel(picker.role)}已有素材，请在参考详情中替换。`,
                    );
                  const binding = mediaBinding(
                    asset,
                    picker.role ??
                      (compact ? roleForKind(asset.kind ?? "image") : role),
                  );
                  if (picker.replace) {
                    const original = draft.references.find(
                      (r) => r.id === picker.replace,
                    )!;
                    session.replaceReference(original.id, {
                      ...binding,
                      role: original.role,
                    });
                  } else add(binding, picker.inline, picker.range);
                  rememberAsset(asset);
                  setPicker(null);
                } catch (e) {
                  setError(String(e));
                }
              }}
            />
          )}
          {subjectDialog?.kind === "library" && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open && ownsReferenceInteraction()) setOpenSubject(null);
              }}
            >
              <DialogContent
                data-canvas-no-zoom={assistant || undefined}
                data-canvas-shortcuts-ignore={assistant || undefined}
                className="max-h-[85dvh] overflow-y-auto sm:max-w-4xl"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  focusSubjectEditor();
                }}
              >
                <DialogTitle>选择主体</DialogTitle>
                <DialogDescription>
                  草稿将引用所选主体的当前版本。
                </DialogDescription>
                {actorID && scopeID && referenceScopeCurrent ? (
                  <UnifiedSubjectLibrary
                    key={`${actorID}/${scopeID}`}
                    actorID={actorID}
                    scopeID={scopeID}
                    onSelect={(subject) =>
                      insertUnifiedSubject(
                        subject,
                        compact && subjectDialog.inline,
                      )
                    }
                  />
                ) : (
                  <Typeset>登录并选择创作空间后使用主体。</Typeset>
                )}
              </DialogContent>
            </Dialog>
          )}
          {subjectDialog?.kind === "create" &&
          actorID &&
          scopeID &&
          referenceScopeCurrent ? (
            <UnifiedSubjectEditor
              key={`${actorID}/${scopeID}`}
              actorID={actorID}
              scopeID={scopeID}
              onClose={() => {
                if (!ownsReferenceInteraction()) return;
                setOpenSubject(null);
                focusSubjectEditor();
              }}
              onSaved={(subject) => {
                if (!ownsReferenceInteraction()) return;
                setSubjectRefresh((value) => value + 1);
                insertUnifiedSubject(subject, true);
              }}
            />
          ) : null}
          {remove && (
            <Dialog open onOpenChange={() => setRemove(null)}>
              <DialogContent>
                <DialogTitle>移除这份参考？</DialogTitle>
                <DialogDescription>
                  {onDisconnect &&
                  incomingSources?.some((source) => source.edgeID === remove)
                    ? "同时断开画布连线并移除对应标签，可撤销。"
                    : "正文中的对应标签也会移除，可撤销。"}
                </DialogDescription>
                <Button
                  onClick={() => {
                    if (
                      onDisconnect &&
                      incomingSources?.some(
                        (source) => source.edgeID === remove,
                      )
                    ) {
                      if (!onDisconnect(remove)) {
                        setError("暂时无法断开，请完成当前输入后重试");
                        setRemove(null);
                        return;
                      }
                      setDetailsID(null);
                    } else session.removeReference(remove);
                    setRemove(null);
                  }}
                >
                  移除参考及标签
                </Button>
                <Button variant="outline" onClick={() => setRemove(null)}>
                  取消
                </Button>
              </DialogContent>
            </Dialog>
          )}
        </section>
      </Popover>
    </TooltipProvider>
  );
}

function CanvasReferenceMenu({
  triggerRef,
  image,
  disabled,
  onUpload,
  onLibrary,
  onCanvas,
}: {
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  image: boolean;
  disabled: boolean;
  onUpload: () => void;
  onLibrary: () => void;
  onCanvas: () => void;
}) {
  const transferFocus = useRef(false);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="secondary"
          data-variant="reference"
          data-size="reference"
          data-reference-add=""
          aria-label="添加参考"
          disabled={disabled}
        >
          <Plus />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label="添加参考素材"
        side="top"
        align="center"
        sideOffset={8}
        collisionPadding={16}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        className="z-[95] flex w-60 max-w-[calc(100vw-32px)] flex-col gap-1 rounded-xl bg-(--canvas-text-menu) text-(--canvas-reference-foreground) ring-0 [&_[role=menuitem]]:min-h-[38px] [&_[role=menuitem]]:gap-2 [&_[role=menuitem]]:px-3 [&_[role=menuitem]]:text-sm [&_[role=menuitem]]:leading-[22px]"
        onCloseAutoFocus={(event) => {
          if (transferFocus.current) event.preventDefault();
          transferFocus.current = false;
        }}
      >
        <DropdownMenuItem onSelect={onUpload}>
          <Upload />
          {image ? "上传图片" : "上传参考内容"}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            transferFocus.current = true;
            onLibrary();
          }}
        >
          <FolderOpen />
          从资产库添加
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            transferFocus.current = true;
            onCanvas();
          }}
        >
          <MousePointer2 />
          从画布选择
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ReferenceRow({
  scroll,
  ...props
}: ComponentProps<"div"> & { scroll: boolean }) {
  const row = <div {...props} />;
  return scroll ? (
    <ScrollArea className="min-w-0">
      {row}
      <ScrollBar orientation="horizontal" />
    </ScrollArea>
  ) : (
    row
  );
}

function ReferenceTileLabel({ children }: { children: string }) {
  return (
    <Badge
      variant="secondary"
      className="absolute inset-x-0.5 bottom-1 w-auto min-w-0 px-0.5"
    >
      <Typeset as="span" className="truncate">
        {children}
      </Typeset>
    </Badge>
  );
}

function ConnectedReference({
  source,
  projectID,
  authorized,
  disabled,
  onAdd,
}: {
  source: CanvasLinkedReferenceSource;
  projectID: string;
  authorized: boolean;
  disabled: boolean;
  onAdd: (source: CanvasReferenceSource, inline: boolean) => void;
}) {
  const text = source.kind === "text" ? source.text : undefined;
  const assetID = source.kind === "text" ? undefined : source.assetID;
  const status = text ? "可预览" : assetID ? "可 @ 引用" : "待补内容";
  const Icon =
    source.kind === "text"
      ? Type
      : source.kind === "video"
        ? Video
        : source.kind === "audio"
          ? AudioLines
          : ImageIcon;
  const tile = (
    <Button
      variant="secondary"
      data-variant="reference"
      size="default"
      data-size="reference"
      className={cn("h-16 w-12", referenceTileClass)}
      title={`${source.title} · ${status}`}
      aria-label={`${source.title}：${text ? "预览文本" : assetID ? "未引用" : "内容为空"}`}
      disabled={!text && (disabled || !assetID)}
      onClick={
        source.kind !== "text" && assetID
          ? () => onAdd(source, false)
          : undefined
      }
    >
      <ReferenceThumbnail className="absolute inset-0">
        {authorized &&
        assetID &&
        (source.kind === "image" || source.kind === "video") ? (
          <ProjectMediaPreview
            projectID={projectID}
            id={assetID}
            kind={source.kind}
            compact
          />
        ) : (
          <Icon data-icon="inline-start" className="-translate-y-2" />
        )}
      </ReferenceThumbnail>
      <ReferenceTileLabel>
        {source.kind === "text" && text
          ? "文本"
          : assetID
            ? "未引用"
            : "待补内容"}
      </ReferenceTileLabel>
    </Button>
  );
  return text ? (
    <Popover>
      <PopoverTrigger asChild>{tile}</PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={16}
        aria-label="参考文本"
        className={referencePopoverClass}
      >
        <PopoverHeader>
          <PopoverTitle>{source.title}</PopoverTitle>
        </PopoverHeader>
        <ScrollArea className="max-h-48 break-words whitespace-pre-wrap [&_[data-slot=scroll-area-viewport]]:max-h-48">
          {text}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  ) : (
    tile
  );
}
