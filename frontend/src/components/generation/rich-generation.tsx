"use client";
import { Typeset } from "@/components/ui/typeset";
import { EffectPresets } from "./effect-presets";
import { useSpaceSwitchGuard } from "@/components/spaces/space-switch-guard";
import { Badge } from "@/components/ui/badge";
import { QuoteCostDetail } from "./quote-cost-detail";
import { GenerationCredits, useGenerationCredits } from "./generation-credits";
import dynamic from "next/dynamic";
import { modelsForCreation, creationModeLabel } from "./creation-contract";
import { creationTypes } from "./creation-types";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";

import type { Transaction } from "@tiptap/pm/state";
import { TextIntentInput } from "./text-intent-input";

import { toast } from "@/components/feedback/notification";
import { CreationComposerSkeleton } from "./composer-skeleton";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { Field, FieldLabel } from "@/components/ui/field";
import { cn } from "cn";
import {
  AtSign,
  RefreshCw,
  SlidersHorizontal,
  WandSparkles,
} from "lucide-react";
import {
  ComposerBar,
  ComposerToolbar,
  ComposerActions,
  ComposerSend,
  ComposerAttachments,
} from "@/components/ui/assistant-ui/elements/composer";

import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useId,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@/components/ui/dialog";

import { getSession } from "@/api/identity";
import { useOptionalSession } from "@/components/auth/session";
import { useReadAccountPreferences } from "@/components/account/account-preferences";
import { supportsSubjectMedia } from "@/components/subjects/unified-reference";
import {
  findProjectModelVersion,
  readProjectModelCatalog,
} from "@/lib/project-model-catalog";
import { getMediaPreview } from "@/api/media";
import {
  createPromptDraft,
  readPromptDraft,
  savePromptDraft,
  listPromptDrafts,
  currentPromptSubmission,
  resolvePromptSubmission,
  validatePromptFragment,
} from "@/api/promptEditor";
import { createFreeQuote, confirmOperationQuote } from "@/api/operations";
import { creditBlockMessage } from "@/components/billing/credit-block";
import { captureRequestContext, RequestError } from "@/lib/request";
import { reconcileLabels } from "./draft-resolution";
import { canonical } from "./draft-save";
import { PromptEditor, PromptShortcutButton } from "./prompt-editor";
import {
  availableModelModes,
  modelAvailableForMode,
} from "./model-availability";
import { ModelPicker } from "./model-picker";
import {
  GenerationParameters,
  generationDurationScale,
  outputCountLimit,
} from "./generation-parameters";
import { GenerationModeSelect } from "./generation-mode-select";
import { tieredImageSize } from "./image-dimensions";
import { GenerationToolbarParameters } from "./generation-toolbar-parameters";
import { ComposerToolbarButton } from "./composer-toolbar";
import { AvatarTextDrive } from "./avatar-text-drive";
import type { VoiceSelection } from "./voice-library-api";
const PromptSkillDialog = dynamic(() =>
  import("./prompt-skill-dialog").then((module) => module.PromptSkillDialog),
);
const VoiceLibrary = dynamic(() =>
  import("./voice-library").then((m) => m.VoiceLibrary),
);
import {
  referenceMode,
  referenceGeneration,
  defaultGenerationDraft,
} from "./reference-mode";
import { ComposerSession, type ComposerSnapshot } from "./composer-session";
import {
  emptyPromptDraft,
  validatePromptDraft,
  type PromptDraft,
} from "./prompt-document";
import {
  DraftSaver,
  draftRequest,
  branchJournal,
  requireSaved,
  type SavedDraft,
  type LocalBranch,
} from "./draft-save";
import {
  ReferenceControls,
  mediaBinding,
  subjectBinding,
} from "./reference-controls";
import { editorIssues, compatibleParams } from "./editor-capabilities";
import {
  fieldsForMode,
  creditAuthorization,
  requireQuote,
  flowError,
  generationSettled,
  generationStatusLabel,
  type Quote,
} from "./contracts";
import { GenerationStatusIcon } from "./generation-placeholder";
import { useCanvasGenerationTask } from "./use-canvas-generation-task";
import { TaskDetail } from "./task-detail";
import type { CanvasComposerOwner, GenerationSeed } from "./generation-input";
import type {
  CanvasReferenceSource,
  CanvasSubjectReferenceSource,
} from "./reference-source";
type Props = {
  reviewQuote?: boolean;
  allowImageLayers?: boolean;
  adoptLabel?: string;
  projectID: string;
  seed: GenerationSeed;
  onLock?: (locked: boolean) => void;
  onCloseGuard?: (guard: (() => Promise<boolean>) | null) => void;
  onAdopt?: (id: string, kind: string) => Promise<void> | void;
  onAdoptText?: (operationID: string, outputID: string) => Promise<void> | void;
  canvas?: CanvasComposerOwner;
  referenceSources?: CanvasReferenceSource[];
  subjectSources?: CanvasSubjectReferenceSource[];
  draftID?: string;
  resumeOperationID?: string;
  inlineTaskName?: string;
  presentation?: "canvas" | "home" | "assistant" | "conversation";
  promptPlaceholder?: string;
  renderReferenceControls?: (options: {
    session: ComposerSession;
    draft: PromptDraft;
    disabled: boolean;
  }) => ReactNode;
  onComposerSession?: (session: ComposerSession | null) => void;
  onSkillShortcut?: () => void;
  onOperationReady?: (operationID: string, draftID: string) => void;
  handoffOnOperationReady?: boolean;
  /** User chose regenerate. Open a fresh quote for review, never confirm it. */
  reviewReuse?: boolean;
  settledOperations?: ReadonlySet<string>;
  onDraftReady?: (draftID: string) => void;
  canvasToolbar?: ReactNode;
  headerActions?: ReactNode;
  projectControl?: ReactNode;
};
function plainSeed(seed: GenerationSeed) {
  const draft = emptyPromptDraft();
  const text =
    seed.reuse?.inputs?.find((i) => i.role === "prompt")?.text ?? seed.prompt;
  draft.document = {
    type: "doc",
    content: text.split("\n").map((text) => ({
      type: "paragraph",
      ...(text ? { content: [{ type: "text" as const, text }] } : {}),
    })),
  };
  draft.params = {
    ...(seed.draft?.aspect_ratio
      ? { aspect_ratio: seed.draft.aspect_ratio }
      : {}),
    ...(seed.draft?.negative_prompt
      ? { negative_prompt: seed.draft.negative_prompt }
      : {}),
    ...(seed.reuse?.params ?? {}),
    output_count: seed.reuse?.output_count ?? seed.draft?.candidate_count ?? 1,
  };
  return draft;
}
function errorText(error: unknown) {
  if (error instanceof RequestError)
    return (
      (
        {
          revision_conflict: "另一窗口已保存更新。请读取服务端或保留本地副本。",
          reference_unavailable:
            "某份参考已失效、无权访问或版本变化，请替换后重试。",
          quote_source_stale:
            "草稿已变化，旧报价不可确认。请放弃旧报价并重新检查。",
          submission_unresolved: "存在未处理的报价或确认，请先恢复该提交。",
          submission_epoch_conflict: "其他窗口已处理这次提交，请刷新提交状态。",
          label_allocation_conflict:
            "编号分配冲突，请保留为新副本或采用服务端版本。",
        } as Record<string, string>
      )[error.code] ??
      creditBlockMessage(error.code) ??
      flowError(error)
    );
  return error instanceof Error ? error.message : "请求失败，请重试。";
}
export function RichGeneration(props: Props) {
  const session = useOptionalSession();
  const readPreferences = useReadAccountPreferences();
  const [bootKey] = useState(() => crypto.randomUUID()),
    [retry, setRetry] = useState(0),
    [opened, setOpened] = useState(props.draftID),
    [ready, setReady] = useState<{
      snapshot: SavedDraft;
      actor: string;
      models: API.ModelResponse[];
      initialModelError: string;
      current: API.SubmissionCurrent;
    } | null>(null),
    [error, setError] = useState("");
  const bootDraft = useRef<PromptDraft | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const { isCurrent: inModelContext } = captureRequestContext();
    async function boot() {
      try {
        const identityRequest =
          session ?? getSession({ signal: controller.signal });
        const [identity, catalog, preferences] = await Promise.all([
          identityRequest,
          readProjectModelCatalog(
            {
              project_id: props.projectID,
              capability:
                props.seed.reuse?.capability ??
                props.seed.capability + ".generate",
              limit: 100,
            },
            { signal: controller.signal },
          )
            .then((models) => ({ models, error: "" }))
            .catch((error) => ({
              models: [] as API.ModelResponse[],
              error: errorText(error),
            })),
          !props.canvas &&
          !opened &&
          !bootDraft.current &&
          props.seed.capability !== "audio" &&
          !["avatar", "motion"].includes(props.seed.creationType ?? "")
            ? Promise.resolve(identityRequest).then((identity) =>
                active && inModelContext() && identity.actor?.id
                  ? readPreferences(identity.actor.id)
                  : undefined,
              )
            : undefined,
        ]);
        if (!active || !inModelContext()) return;
        if (!identity.actor?.id) throw new RequestError("session_invalid");
        const availableModels = modelsForCreation(
          catalog.models,
          props.seed.creationType,
          { allowImageLayers: props.allowImageLayers },
        );
        let snapshot: SavedDraft;
        if (props.canvas) {
          if (props.presentation === "canvas" && !props.canvas.readOnly)
            await props.canvas.waitForNode?.();
          snapshot = {
            draft_id: props.canvas.contextKey,
            revision: 1,
            draft_hash: "canvas",
            input_hash: "canvas",
            draft: props.canvas.draft,
          };
        } else if (opened) {
          snapshot = requireSaved(
            await readPromptDraft(
              { pid: props.projectID, id: opened },
              { signal: controller.signal },
            ),
          );
        } else {
          let draft =
            bootDraft.current ?? props.seed.composer ?? plainSeed(props.seed);
          if (!bootDraft.current) {
            if (props.seed.reuse?.editor_draft) {
              validatePromptDraft(props.seed.reuse.editor_draft);
              draft = structuredClone(props.seed.reuse.editor_draft);
            }
            draft = structuredClone(draft);
            if (preferences?.prompt_suffix && !props.seed.reuse?.editor_draft)
              draft.document.content.push({
                type: "paragraph",
                content: [{ type: "text", text: preferences.prompt_suffix }],
              });
            const add = (ref: ReturnType<typeof mediaBinding>) => {
              ref.order = draft.references.length;
              draft.references.push(ref);
              const kind =
                ref.source.kind === "subject" ||
                ref.source.kind === "canvas_subject"
                  ? "subject"
                  : ref.mediaKind;
              draft.labelState.allocations[ref.id] = {
                labelKind: kind,
                ordinal: (draft.labelState.highWater[kind] =
                  (draft.labelState.highWater[kind] ?? 0) + 1),
              };
              draft.document.content[0].content ??= [];
              draft.document.content[0].content.push({
                type: "reference",
                attrs: { referenceId: ref.id },
              });
            };
            if (props.seed.subject)
              add(subjectBinding(props.seed.subject, "subject"));
            const oldMedia = props.seed.reference
              ? [
                  {
                    media_asset_id: props.seed.reference.assetID,
                    role: "reference_" + props.seed.reference.kind,
                  },
                ]
              : props.seed.reuse?.editor_draft
                ? []
                : (props.seed.reuse?.inputs?.filter((i) => i.media_asset_id) ??
                  []);
            for (const ref of oldMedia) {
              const preview = await getMediaPreview(
                { pid: props.projectID, asset_id: ref.media_asset_id! },
                { signal: controller.signal },
              );
              if (preview.asset?.project_id !== props.projectID)
                throw new RequestError("invalid_receipt");
              add(mediaBinding(preview.asset, ref.role ?? "reference_image"));
            }
            if (
              props.presentation === "conversation" ||
              props.presentation === "home"
            )
              draft = defaultGenerationDraft(
                draft,
                draft.mode
                  ? availableModels.filter((entry) =>
                      modelAvailableForMode(entry, draft.mode),
                    )
                  : availableModels,
                props.seed.creationType === "video",
              );
            bootDraft.current = structuredClone(draft);
          }
          snapshot = requireSaved(
            await createPromptDraft(
              { pid: props.projectID },
              { expected_revision: 0, draft: draftRequest(draft) },
              {
                headers: { "Idempotency-Key": bootKey },
                signal: controller.signal,
              },
            ),
          );
        }
        const source = props.canvas
          ? {
              owner_kind: "canvas_input",
              canvas_id: props.seed.source!.canvas_id,
              node_id: props.seed.source!.node_id,
            }
          : { owner_kind: "prompt_draft", draft_id: snapshot.draft_id };
        const current = await currentPromptSubmission(
          { pid: props.projectID, ...source },
          { signal: controller.signal },
        );
        if (!Number.isSafeInteger(current.epoch))
          throw new RequestError("invalid_receipt");
        if (active && inModelContext()) {
          props.onDraftReady?.(snapshot.draft_id);
          setReady({
            snapshot,
            actor: identity.actor.id,
            models: availableModels,
            initialModelError: catalog.error,
            current,
          });
          setError("");
        }
      } catch (error) {
        if (active && inModelContext()) setError(readErrorMessage(error));
      }
    }
    void boot();
    return () => {
      active = false;
      controller.abort();
    };
    // Initial seed and owner are immutable for this mounted workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.projectID, opened, retry, bootKey]);
  if (
    !ready &&
    (props.presentation === "conversation" || props.presentation === "home")
  ) {
    if (!error)
      return (
        <CreationComposerSkeleton
          label="正在加载创作编辑器"
          headerActions={props.headerActions}
        />
      );
    return (
      <ComposerBar role="group" className="min-w-0">
        <ErrorState
          title="无法加载编辑器"
          detail={error}
          retrying={false}
          onRetry={() => {
            setError("");
            setRetry((n) => n + 1);
          }}
        />
        <ComposerToolbar
          role="group"
          className="creation-tools"
          aria-label="生成工具"
        >
          {props.headerActions}
        </ComposerToolbar>
      </ComposerBar>
    );
  }
  if (!ready && error && props.presentation)
    return (
      <FeedbackToast
        message={error}
        action={{
          label: "重试",
          onClick: () => {
            setError("");
            setRetry((n) => n + 1);
          },
        }}
      />
    );
  if (!ready)
    return error ? (
      <ContentState
        className={cn(
          "min-h-52",
          props.presentation === "canvas" && "canvas-generator-loading",
        )}
        state="error"
        title="编辑器暂时无法加载"
        description={error}
        actions={
          <>
            {props.headerActions}
            <Button
              onClick={() => {
                setError("");
                setRetry((n) => n + 1);
              }}
            >
              重试
            </Button>
          </>
        }
      />
    ) : (
      <div
        role="status"
        aria-label="正在加载编辑器"
        className={cn(
          "flex min-h-52 flex-col gap-4 p-4",
          props.presentation === "canvas" && "canvas-generator-loading",
        )}
      >
        <span className="sr-only">正在核验身份、草稿和未决提交…</span>
        <Skeleton className="size-14" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-7 w-2/3" />
      </div>
    );
  return (
    <EditorWorkspace
      key={ready.snapshot.draft_id}
      {...props}
      {...ready}
      onOpen={(id) => {
        setReady(null);
        setOpened(id);
        setRetry((n) => n + 1);
      }}
    />
  );
}
function EditorWorkspace({
  reviewQuote = false,
  allowImageLayers = true,
  adoptLabel,
  projectID,
  seed,
  onLock,
  onCloseGuard,
  onAdopt,
  onAdoptText,
  canvas,
  referenceSources,
  subjectSources,
  presentation,
  promptPlaceholder,
  renderReferenceControls,
  onComposerSession,
  onOperationReady,
  handoffOnOperationReady,
  reviewReuse,
  settledOperations,
  resumeOperationID,
  inlineTaskName,
  onSkillShortcut,
  headerActions,
  canvasToolbar,
  projectControl,
  snapshot,
  actor,
  models: initialModels,
  initialModelError,
  current: initialCurrent,
  onOpen,
}: Props & {
  snapshot: SavedDraft;
  actor: string;
  models: API.ModelResponse[];
  initialModelError: string;
  current: API.SubmissionCurrent;
  onOpen: (id: string) => void;
}) {
  const [initialDraft] = useState(() =>
    presentation === "canvas" && !canvas?.readOnly && !initialCurrent.submission
      ? defaultGenerationDraft(
          snapshot.draft,
          initialModels,
          false,
          canvas?.preferredRatio,
        )
      : snapshot.draft,
  );
  const formFieldId = useId();
  const [voiceLibraryOpen, setVoiceLibraryOpen] = useState(false);
  const [textSettingsOpen, setTextSettingsOpen] = useState(false);
  const canvasText = presentation === "canvas" && seed.capability === "text";
  const voiceLibraryButton = useRef<HTMLButtonElement>(null);
  const inConversation = presentation === "conversation";
  const entryLayout = presentation === "home" || inConversation;
  const openAcceptedWorkspace =
    presentation === "home" || handoffOnOperationReady
      ? onOperationReady
      : null;
  const compact =
    presentation === "canvas" || entryLayout || presentation === "assistant";
  const directVideo =
    (entryLayout || presentation === "canvas") &&
    (seed.creationType ?? seed.capability) === "video";
  const directCanvasSubmission = presentation === "canvas" && !reviewQuote;
  const [quoteReviewOpen, setQuoteReviewOpen] = useState(
    presentation !== "assistant",
  );

  const [models, setModels] = useState(initialModels);
  const catalog = useRef(initialModels);
  useEffect(() => {
    catalog.current = models;
  }, [models]);
  const resolveReferenceGeneration = useCallback(
    (
      value: PromptDraft,
      previous?: Pick<PromptDraft, "modelVersion" | "mode">,
    ) =>
      referenceGeneration(
        value,
        catalog.current.find(
          (item) => item.current_version?.id === value.modelVersion,
        ),
        previous,
        directVideo,
      ),
    [directVideo],
  );
  const [modelError, setModelError] = useState(initialModelError);
  const [modelRetryAttempt, setModelRetryAttempt] = useState(0);
  const [reloadingModels, setReloadingModels] = useState(false);
  const modelRequest = useRef<AbortController | null>(null);
  useEffect(() => () => modelRequest.current?.abort(), []);
  async function retryModels() {
    if (modelRequest.current) return;
    const controller = new AbortController();
    const { isCurrent: inModelContext } = captureRequestContext();
    modelRequest.current = controller;
    setReloadingModels(true);
    try {
      const result = await readProjectModelCatalog(
        {
          project_id: projectID,
          capability: seed.reuse?.capability ?? seed.capability + ".generate",
          limit: 100,
        },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted && inModelContext()) {
        const available = modelsForCreation(result, seed.creationType, {
          allowImageLayers,
        });
        catalog.current = available;
        setModels(available);
        setModelError("");
        if (
          presentation === "canvas" &&
          session &&
          !frozen &&
          !current.submission &&
          !session.pendingTarget
        ) {
          const before = session.snapshot().draft;
          const next = defaultGenerationDraft(
            before,
            available,
            false,
            canvas?.preferredRatio,
          );
          if (next !== before && next.modelVersion && next.mode) {
            if (!canvasEdited.current) {
              session.applyAuthoritative(
                next,
                session.editor.state.tr.setMeta(
                  "composer-display-defaults",
                  before,
                ),
              );
            } else {
              session.resolveModeSelection(
                session.beginModeSelection({
                  modelVersion: next.modelVersion,
                  mode: next.mode,
                }),
              );
            }
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && inModelContext()) {
        setModels([]);
        setModelError(errorText(error));
        setModelRetryAttempt((attempt) => attempt + 1);
      }
    } finally {
      if (!controller.signal.aborted) setReloadingModels(false);
      modelRequest.current = null;
    }
  }
  const [skillSource, setSkillSource] = useState<PromptDraft | null>(null);
  const [replicaId] = useState(() => crypto.randomUUID()),
    [session, setSession] = useState<ComposerSession | null>(null),
    [draft, setDraft] = useState(initialDraft),
    [seq, setSeq] = useState(0),
    [current, setCurrent] = useState(initialCurrent),
    [quote, setQuote] = useState<Quote | null>(null),
    [quoteSeq, setQuoteSeq] = useState(-1),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [confirmUnknown, setConfirmUnknown] = useState(false),
    [task, setTask] = useState<string | null>(
      initialCurrent.submission?.state === "accepted"
        ? (initialCurrent.submission.operation_id ?? null)
        : (resumeOperationID ?? null),
    ),
    [revision, setRevision] = useState(snapshot.revision),
    [saveState, setSaveState] = useState("已保存"),
    [suspended, setSuspended] = useState(false),
    [sourceCheck, setSourceCheck] = useState<{
      key: string;
      error?: string;
    } | null>(null),
    [branches, setBranches] = useState<LocalBranch[]>([]),
    [drafts, setDrafts] = useState<API.DraftSnapshot[]>([]),
    [draftsLoaded, setDraftsLoaded] = useState(false),
    [draftCursor, setDraftCursor] = useState<string | undefined>(),
    [conversion, setConversion] = useState<{
      seq: number;
      params: PromptDraft["params"];
    } | null>(null),
    [serverConflict, setServerConflict] = useState<SavedDraft | null>(null);
  useEffect(() => {
    onComposerSession?.(session);
    return () => onComposerSession?.(null);
  }, [session, onComposerSession]);

  const contextKey = `${actor}/${projectID}/${canvas?.contextKey ?? snapshot.draft_id}`;
  const sessionRef = useRef<ComposerSession | null>(null);
  const firstDirtyAt = useRef<number | null>(null);
  const saver = useRef<DraftSaver | null>(null),
    busy = useRef(false),
    alive = useRef(true),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    submission = useRef<LocalBranch["pendingSubmission"]>(undefined),
    latest = useRef<ComposerSnapshot>({
      contextKey,
      replicaId,
      localSeq: 0,
      draft: initialDraft,
    });
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const sourceKey = JSON.stringify([draft.references, sourceEpoch]);
  const sourceReady =
    draft.references.length === 0 ||
    (sourceCheck?.key === sourceKey && !sourceCheck.error);
  useEffect(() => {
    if (!latest.current.draft.references.length) return;
    const controller = new AbortController();
    const value = structuredClone(latest.current.draft);
    value.document = { type: "doc", content: [{ type: "paragraph" }] };
    void validatePromptFragment({ pid: projectID }, draftRequest(value), {
      signal: controller.signal,
    })
      .then(() => {
        if (!controller.signal.aborted) setSourceCheck({ key: sourceKey });
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setSourceCheck({ key: sourceKey, error: errorText(e) });
      });
    return () => controller.abort();
  }, [sourceKey, projectID]);
  const frozen = confirmUnknown || canvas?.readOnly === true;
  const hasPrompt = draft.document.content.some((paragraph) =>
    paragraph.content?.some(
      (node) =>
        node.type === "reference" || (node.type === "text" && node.text.trim()),
    ),
  );
  const recoveredChanged =
    !quote &&
    !!current.submission?.draft &&
    (canonical(draft) !== canonical(current.submission.draft) ||
      (!canvas &&
        current.submission.input_source?.kind === "prompt_draft" &&
        current.submission.input_source.revision !== revision));
  const activeQuote = quote ?? current.submission?.quote;
  const quoteAmountKnown =
    creditAuthorization(
      activeQuote?.quote_detail,
      activeQuote?.quote_micros,
    ) !== null &&
    Number.isSafeInteger(activeQuote?.quote_micros) &&
    typeof activeQuote?.quote_micros === "number" &&
    activeQuote.quote_micros >= 0;
  const [expiredQuote, setExpiredQuote] = useState<API.EditorQuote | null>(
    null,
  );
  const quoteExpired = !!activeQuote && expiredQuote === activeQuote;
  useEffect(() => {
    if (!activeQuote) return;
    const expires = Date.parse(activeQuote.expires_at ?? "");
    let timeout: ReturnType<typeof setTimeout>;
    function schedule() {
      const remaining = expires - Date.now();
      timeout = setTimeout(
        () => {
          if (!Number.isFinite(remaining) || Date.now() >= expires) {
            setExpiredQuote(activeQuote!);
          } else {
            schedule();
          }
        },
        Number.isFinite(remaining)
          ? Math.max(0, Math.min(remaining, 2_147_483_647))
          : 0,
      );
    }
    schedule();
    return () => clearTimeout(timeout);
  }, [activeQuote]);
  // A reference-first composer may start with an entire subject before any model
  // is selected. Keep the draft intact when no published mode accepts its media.
  const matchReferences =
    !!renderReferenceControls && draft.references.length > 0;
  const modelChoices = matchReferences
    ? models.filter((candidate) => {
        const modelVersion = candidate.current_version?.id;
        if (!modelVersion) return false;
        const target = { ...draft, modelVersion };
        const mode = referenceMode(target, candidate, directVideo);
        return (
          !!mode &&
          !editorIssues({ ...target, mode }, candidate, {
            referencesOnly: true,
          }).length
        );
      })
    : models;
  const referenceProblem =
    matchReferences && models.length && !modelChoices.length
      ? "暂无支持当前参考的模型"
      : undefined;
  const model = modelChoices.find(
    (m) => m.current_version?.id === draft.modelVersion,
  );
  const issues = editorIssues(draft, model);
  const estimateIssues = editorIssues(draft, model, {
    // Text estimates need an actual input. Focusing a saved shot opens an
    // empty generation draft, even when the node already has content.
    allowEmptyPrompt: seed.capability !== "text",
    allowMissingReferences: [
      "image2image",
      "image_layers",
      "image2video",
      "omni_reference",
      "video_edit",
      "video_extend",
      "omni_audio",
      "video_dubbing",
      "video_translation",
      "audio_separation",
    ].includes(draft.mode ?? ""),
  });

  const pendingMode = session?.pendingTarget;
  const creditPreview = useGenerationCredits({
    projectID,
    draft,
    enabled:
      !!model &&
      !estimateIssues.length &&
      !pendingMode &&
      sourceReady &&
      !current.submission,
    regenerate: !!seed.reuse,
  });
  const creditDisplay =
    model && !current.submission ? (
      <GenerationCredits
        preview={creditPreview}
        display={canvasText ? "summary" : "popover"}
      />
    ) : null;
  const canQuote =
    !!session &&
    !frozen &&
    !issues.length &&
    !pendingMode &&
    sourceReady &&
    (presentation !== "canvas" || creditPreview.status !== "unavailable");
  const assistantDisabled =
    pending ||
    confirmUnknown ||
    (!current.submission && (!session || frozen || !hasPrompt));
  const quoteDisabled =
    pending ||
    confirmUnknown ||
    ((presentation === "canvas" || entryLayout) && !canQuote);
  const updateStatus = useCallback(() => {
    const s = saver.current;
    if (!s || !alive.current) return;
    setRevision(s.branch.serverRevision);
    setSaveState(
      s.localError
        ? "本地恢复不可用"
        : (
            {
              dirty: "未保存",
              saving: "保存中…",
              saved: "已保存",
              unknown: "保存结果待确认",
              conflict: "保存冲突",
            } as const
          )[s.status],
    );
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!canvas) {
      saver.current = new DraftSaver({
        snapshot: latest.current,
        saved: snapshot,
        revision: snapshot.revision,
        draftId: snapshot.draft_id,
        send: async (request) =>
          requireSaved(
            await savePromptDraft(
              { pid: projectID, id: request.draftId! },
              {
                expected_revision: request.expectedRevision,
                draft: draftRequest(request.snapshot.draft),
              },
              { headers: { "Idempotency-Key": request.key } },
            ),
          ),
        persist:
          presentation === "canvas" ? async () => {} : branchJournal.write,
        changed: updateStatus,
      });
    }
    if (!canvas && presentation !== "canvas")
      branchJournal
        .list(contextKey)
        .then((found) => {
          if (alive.current)
            setBranches(
              found.filter(
                (b) =>
                  b.replicaId !== replicaId &&
                  (b.pendingSave ||
                    b.pendingSubmission ||
                    b.ackedSeq !== b.snapshot.localSeq),
              ),
            );
        })
        .catch(() => {
          if (alive.current) setSaveState("本地恢复不可用");
        });
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      void saver.current?.flush().catch(() => {});
      saver.current?.dispose();
    };
  }, [
    contextKey,
    replicaId,
    snapshot,
    projectID,
    updateStatus,
    canvas,
    presentation,
  ]);
  useEffect(() => {
    onLock?.(frozen || pending);
    return () => {
      onLock?.(false);
    };
  }, [frozen, pending, onLock]);
  useEffect(() => {
    if (canvas) return;
    const before = (e: BeforeUnloadEvent) => {
      if (saver.current?.status !== "saved" || confirmUnknown) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [confirmUnknown, canvas]);
  useEffect(() => {
    const suspend = () => {
      saver.current?.dispose();
      session?.cancelModeSelection();
      session?.editor.setEditable(false);
      setSuspended(true);
    };
    const check = () => {
      if (document.visibilityState === "visible") {
        setSourceEpoch((epoch) => epoch + 1);
        void getSession()
          .then((identity) => {
            if (identity.actor?.id !== actor) suspend();
          })
          .catch((error: unknown) => {
            if (
              error instanceof RequestError &&
              [401, 403].includes(error.status)
            )
              suspend();
          });
      }
    };
    const channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel("glowloom-private-cache")
        : null;
    if (channel) channel.onmessage = suspend;
    window.addEventListener("glowloom:private-cache-cleared", suspend);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      channel?.close();
      window.removeEventListener("glowloom:private-cache-cleared", suspend);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, [actor, session]);
  const publishedCanvasSeq = useRef(0);
  const canvasEdited = useRef(false);
  const ownerSessionCleanup = useRef<(() => void) | undefined>(undefined);
  const changed = useCallback(
    (value: ComposerSnapshot, transaction?: Transaction) => {
      const previous = latest.current;
      latest.current = value;
      setDraft(value.draft);
      setSeq(value.localSeq);
      saver.current?.edit(value);
      if (transaction?.getMeta("composer-authoritative")) {
        publishedCanvasSeq.current = value.localSeq;
        canvasEdited.current = false;
        return;
      }
      if (canvas) {
        if (
          !canvas.readOnly &&
          publishedCanvasSeq.current !== value.localSeq &&
          (canvas.collaboration || !sessionRef.current?.composing)
        ) {
          publishedCanvasSeq.current = value.localSeq;
          canvasEdited.current = true;
          if (canvas.collaboration) canvas.onChange(value.draft, transaction);
          else canvas.onChange(value.draft);
        }
        return;
      }
      if (previous.localSeq === value.localSeq && !firstDirtyAt.current) return;
      firstDirtyAt.current ??= Date.now();
      if (timer.current) clearTimeout(timer.current);
      const autosave = () => {
        if (sessionRef.current?.composing) {
          timer.current = setTimeout(autosave, 100);
          return;
        }
        void saver.current
          ?.flush()
          .then(() => {
            firstDirtyAt.current = null;
          })
          .catch((e) => {
            if (alive.current) setError(errorText(e));
          });
      };
      timer.current = setTimeout(
        autosave,
        Math.max(0, Math.min(800, 5000 - (Date.now() - firstDirtyAt.current))),
      );
    },
    [canvas],
  );
  async function flush() {
    if (session?.composing) throw new Error("请先完成当前输入法组合。");
    if (canvas) return canvas.flush(latest.current.draft);
    if (!saver.current) throw new Error("保存协调器尚未就绪");
    const saved = await saver.current.flush();
    return {
      kind: "prompt_draft",
      draft_id: saved.draft_id,
      revision: saved.revision,
    } satisfies API.InputSource;
  }
  async function saveBeforeLeave() {
    if (confirmUnknown || busy.current) return false;
    try {
      await flush();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  }
  useSpaceSwitchGuard(saveBeforeLeave);
  useEffect(() => {
    onCloseGuard?.(saveBeforeLeave);
    return () => onCloseGuard?.(null);
  });
  async function discover() {
    const source = canvas
      ? {
          owner_kind: "canvas_input",
          canvas_id: seed.source!.canvas_id,
          node_id: seed.source!.node_id,
        }
      : { owner_kind: "prompt_draft", draft_id: snapshot.draft_id };
    const value = await currentPromptSubmission({ pid: projectID, ...source });
    if (!Number.isSafeInteger(value.epoch))
      throw new RequestError("invalid_receipt");
    setCurrent(value);
    if (value.submission?.state === "accepted") {
      setConfirmUnknown(false);
      setTask(value.submission.operation_id ?? null);
    }
    return value;
  }
  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  async function loadDrafts() {
    await run(async () => {
      const page = await listPromptDrafts({ pid: projectID });
      setDrafts(
        (page.items ?? []).filter((d) => !d.draft?.params?.studio_v1_0),
      );
      setDraftCursor(page.next_cursor);
      setDraftsLoaded(true);
    });
  }
  async function getQuote() {
    if (compact && (issues.length || pendingMode || !sourceReady)) {
      setError(
        issues[0] ??
          (pendingMode
            ? "正在核验模型，请稍后再试。"
            : "正在核验参考内容，请稍后再试。"),
      );
      return;
    }
    if ((presentation === "canvas" || entryLayout) && !canQuote) return;
    if (compact) setQuoteReviewOpen(!directCanvasSubmission);
    await run(() => prepareQuote(directCanvasSubmission));
  }
  async function prepareQuote(submitImmediately = false) {
    if (issues.length || pendingMode || !sourceReady)
      throw new Error(issues[0] ?? "请等待参考内容核验完成。");
    const captured = latest.current.localSeq;
    const pointer = await flush();
    if (latest.current.localSeq !== captured)
      throw new Error("保存期间输入已更新，请重新检查费用。");
    const recovered = await discover();
    if (recovered.submission) {
      setQuote(null);
      throw new Error("请先处理已有提交，再创建下一报价。");
    }
    const intent = submission.current ?? {
      key: crypto.randomUUID(),
      body: {
        input_source: pointer,
        expected_submission_epoch: recovered.epoch,
        force_regenerate: !!seed.reuse,
      },
    };
    submission.current = intent;
    await saver.current?.setSubmission(intent);
    const result = requireQuote(
      await createFreeQuote({ pid: projectID }, intent.body, {
        headers: { "Idempotency-Key": intent.key },
      }),
    );
    if (!result.confirm_key || !result.submission_id)
      throw new RequestError("invalid_receipt");
    intent.confirmKey = result.confirm_key;
    await saver.current?.setSubmission(intent);
    const owner = await discover();
    if (submitImmediately) {
      if (!alive.current || !session?.editor.isEditable) return;
      const receipt = owner.submission;
      if (
        receipt?.state !== "quoted" ||
        receipt.id !== result.submission_id ||
        receipt.operation_id !== result.operation_id ||
        receipt.confirm_key !== result.confirm_key ||
        !sameSource(pointer, receipt.input_source)
      )
        throw new RequestError("invalid_receipt");
      if (captured !== latest.current.localSeq)
        throw new Error("输入已变化，请重新生成。");
      if (!result.confirmable)
        throw new Error("当前报价不可用，请检查积分余额或调整生成参数。");
      setQuote(result);
      setQuoteSeq(captured);
      if (creditAuthorization(result.quote_detail)?.supplement) {
        setQuoteReviewOpen(true);
        return;
      }
      await confirmQuote({
        quote: result,
        seq: captured,
        source: pointer,
      });
      return;
    }
    if (latest.current.localSeq === captured) {
      setQuote(result);
      setQuoteSeq(captured);
    }
  }
  async function refreshQuote() {
    if (confirmUnknown) return;
    await run(async () => {
      await resolveSubmission("discard_quote");
      await prepareQuote();
    });
  }
  async function confirm() {
    await run(async () => confirmQuote());
  }
  async function reconcileConfirmation() {
    if (!confirmUnknown) return;
    await run(async () => {
      const original = current.submission;
      const recovered = await discover();
      if (recovered.submission?.state === "accepted") return;
      if (
        recovered.submission?.state !== "quoted" ||
        recovered.submission.operation_id !== original?.operation_id ||
        recovered.submission.confirm_key !== original?.confirm_key
      )
        throw new Error("原请求仍待核对，请稍后重试。");
      // Replaying the original confirmation recovers its receipt; it never creates a quote.
      await confirmQuote();
    });
  }
  async function confirmQuote(fresh?: {
    quote: Quote;
    seq: number;
    source: API.InputSource;
  }) {
    const checkedQuote = fresh?.quote ?? activeQuote;
    // An unknown confirmation must retain its original key even after expiry.
    if (!confirmUnknown) {
      if (!isUnexpiredQuote(checkedQuote?.expires_at))
        throw new Error("报价已过期，请重新检查费用。");
      if ((!fresh && !quoteAmountKnown) || checkedQuote?.confirmable !== true)
        throw new Error("当前报价不可确认，请重新检查费用。");
    }
    if (session?.pendingTarget) throw new Error("模式选择尚未完成。");
    const sub = current.submission;
    const confirmKey =
      fresh?.quote.confirm_key ?? sub?.confirm_key ?? quote?.confirm_key;
    const operation =
      fresh?.quote.operation_id ?? sub?.operation_id ?? quote?.operation_id;
    if (!operation || !confirmKey) throw new Error("请先恢复报价。");
    if (
      (fresh || quote) &&
      (fresh?.seq ?? quoteSeq) !== latest.current.localSeq
    )
      throw new Error("输入已变化，请重新报价。");
    if (!fresh && !quote && !confirmUnknown) {
      const saved = await flush();
      if (!sameSource(saved, sub?.input_source))
        throw new Error("草稿已变化，请放弃旧报价后重新检查。");
    }
    const intent = submission.current ?? {
      key: crypto.randomUUID(),
      body: { input_source: fresh?.source ?? sub?.input_source },
      confirmKey,
    };
    intent.confirmRequested = true;
    submission.current = intent;
    await saver.current?.setSubmission(intent);
    setConfirmUnknown(true);
    try {
      const result = await confirmOperationQuote(
        { id: operation },
        { project_id: projectID },
        { headers: { "Idempotency-Key": confirmKey } },
      );
      if (!result.reservation_id) throw new RequestError("invalid_receipt");
      setConfirmUnknown(false);
      setTask(operation);
      setQuote(null);
      await discover();
    } catch (e) {
      if (e instanceof RequestError && e.status >= 400 && e.status < 500)
        setConfirmUnknown(false);
      throw e;
    }
  }
  async function resolve(action: "discard_quote" | "acknowledge_result") {
    await run(() => resolveSubmission(action));
  }
  async function resolveSubmission(
    action: "discard_quote" | "acknowledge_result",
  ) {
    const sub = current.submission;
    if (!sub?.id) throw new Error("没有可处理的提交");
    const key = `${sub.id}:${action}`;
    const storageKey = resolveKeys.current.get(key) ?? crypto.randomUUID();
    resolveKeys.current.set(key, storageKey);
    const value = await resolvePromptSubmission(
      { pid: projectID, id: sub.id },
      { action, expected_epoch: current.epoch },
      { headers: { "Idempotency-Key": storageKey } },
    );
    setCurrent(value);
    setQuote(null);
    setConfirmUnknown(false);
    submission.current = undefined;
    await saver.current?.setSubmission(undefined);
  }
  const resolveKeys = useRef(new Map<string, string>());
  const firstReview = useRef(
    !!(reviewReuse && inConversation && seed.reuse?.editor_draft),
  );
  const reviewOriginal = useEffectEvent(() => {
    if (
      !firstReview.current ||
      !session ||
      pending ||
      pendingMode ||
      !sourceReady
    )
      return;
    firstReview.current = false;
    if (current.submission || latest.current.localSeq !== 0 || !canQuote) {
      setError(issues[0] ?? "请核对当前输入与生成参数后重新获取报价。");
      return;
    }
    void getQuote();
  });
  useEffect(() => {
    reviewOriginal();
  }, [canQuote, session, pending, pendingMode, sourceReady]);
  const reportedOperation = useRef<string | null>(null);
  const acknowledgedOperation = useRef<string | null>(null);
  // Confirmation reserves credits. Only a settled or released receipt
  // can retire this input. Reopening a node must not submit it a second time.
  const canvasSubmission =
    presentation === "canvas" && current.submission?.state === "accepted";
  const canvasTask = useCanvasGenerationTask(
    canvasSubmission && task && seed.source?.canvas_id && seed.source.node_id
      ? {
          projectID,
          canvasID: seed.source.canvas_id,
          nodeID: seed.source.node_id,
          operationID: task,
          identity: canvas?.taskIdentity ?? contextKey,
        }
      : null,
  );
  const reportOperation = useEffectEvent(async (operationID: string) => {
    if (reportedOperation.current === operationID) return;
    reportedOperation.current = operationID;
    if (openAcceptedWorkspace) {
      openAcceptedWorkspace(operationID, snapshot.draft_id);
      return;
    }
    if (
      canvasSubmission &&
      initialCurrent.submission?.state === "accepted" &&
      initialCurrent.submission.operation_id === operationID
    )
      return;
    if (
      compact &&
      !canvasSubmission &&
      !settledOperations &&
      current.submission?.state === "accepted"
    ) {
      try {
        await resolveSubmission("acknowledge_result");
      } catch (cause) {
        toast.error(errorText(cause));
      }
    }
    onOperationReady?.(operationID, snapshot.draft_id);
  });
  useEffect(() => {
    if (
      task &&
      !pending &&
      (!compact || current.submission?.state === "accepted")
    )
      void reportOperation(task);
  }, [task, pending, compact, current.submission?.state]);
  const settled = canvasSubmission
    ? generationSettled(canvasTask.data)
    : !!task && !!settledOperations?.has(task);
  const acknowledgeSettled = useEffectEvent((operationID: string) => {
    if (acknowledgedOperation.current === operationID) return;
    acknowledgedOperation.current = operationID;
    void resolve("acknowledge_result");
  });
  useEffect(() => {
    if (task && settled && !pending && current.submission?.state === "accepted")
      acknowledgeSettled(task);
  }, [task, settled, pending, current.submission?.state]);

  async function selectMode(version: string, mode: string) {
    if (!session || !version) return;
    if (!mode) {
      setError("该模型不支持当前参考组合，请选择其他模型。");
      return;
    }
    const request = session.beginModeSelection({ modelVersion: version, mode });
    const { isCurrent: inModelContext } = captureRequestContext();
    try {
      const fresh = await findProjectModelVersion(
        {
          project_id: projectID,
          capability: seed.reuse?.capability ?? seed.capability + ".generate",
          limit: 100,
        },
        version,
      );
      if (session.pendingTarget?.selectionEpoch !== request.selectionEpoch)
        return;
      if (!inModelContext()) {
        session.cancelModeSelection();
        return;
      }
      const found =
        fresh && !allowImageLayers
          ? modelsForCreation([fresh], seed.creationType, {
              allowImageLayers,
            })[0]
          : fresh;
      // Apply fresh capability facts even when the requested mode is rejected.
      setModels((values) =>
        values.map((value) =>
          value.current_version?.id === version
            ? (found ?? {
                ...value,
                available: false,
                mode_availability: [],
                status: "disabled",
              })
            : value,
        ),
      );
      catalog.current = catalog.current.map((item) =>
        item.current_version?.id === version
          ? (found ?? { ...item, available: false, mode_availability: [] })
          : item,
      );
      if (!found || !modelAvailableForMode(found))
        throw new Error("该模型当前不可用");
      if (!modelAvailableForMode(found, mode))
        throw new Error("该模型模式已不可用");
      session.resolveModeSelection(request);
    } catch (error) {
      if (session.pendingTarget?.selectionEpoch !== request.selectionEpoch)
        return;
      session.cancelModeSelection();
      if (inModelContext()) setError(errorText(error));
    }
  }
  async function recover(branch: LocalBranch) {
    await run(async () => {
      if (branch.inputRecovery) {
        const editor = sessionRef.current;
        const { isCurrent } = captureRequestContext();
        const sequence = latest.current.localSeq;
        const fresh = (await branchJournal.list(contextKey)).find(
          (value) =>
            value.replicaId === branch.replicaId && value.inputRecovery,
        );
        if (
          !fresh ||
          !editor ||
          !alive.current ||
          editor !== sessionRef.current ||
          !isCurrent() ||
          sequence !== latest.current.localSeq
        )
          throw new Error("恢复文字已变化或无权访问，请重新核验。");
        // No await between the final authorization/fence check and adoption.
        editor.adoptDraft(fresh.snapshot.draft);
        return;
      }
      let expectedRevision = branch.serverRevision;
      if (branch.pendingSave) {
        const r = branch.pendingSave;
        const saved = r.draftId
          ? await savePromptDraft(
              { pid: projectID, id: r.draftId },
              {
                expected_revision: r.expectedRevision,
                draft: draftRequest(r.snapshot.draft),
              },
              { headers: { "Idempotency-Key": r.key } },
            )
          : await createPromptDraft(
              { pid: projectID },
              { expected_revision: 0, draft: draftRequest(r.snapshot.draft) },
              { headers: { "Idempotency-Key": r.key } },
            );
        expectedRevision = requireSaved(saved).revision;
      }
      if (branch.pendingSubmission) {
        submission.current = structuredClone(branch.pendingSubmission);
        await saver.current?.setSubmission(submission.current);
        await discover();
        if (branch.pendingSubmission.confirmRequested) setConfirmUnknown(true);
      }
      const saved = await readPromptDraft({
        pid: projectID,
        id: snapshot.draft_id,
      });
      const server = requireSaved(saved);
      if (server.revision !== expectedRevision) {
        setServerConflict(server);
        throw new Error("该本地分支的服务端基线已变化，可将它保留为新副本。");
      }
      saver.current?.rebase(server);
      session?.adoptDraft(branch.snapshot.draft);
    });
  }
  async function copyDraft(value: PromptDraft) {
    value = structuredClone(value);
    for (const ref of value.references) {
      if (ref.source.kind === "pending_upload") {
        ref.bindingGeneration++;
        ref.source = {
          kind: "pending_upload",
          clientUploadId: crypto.randomUUID(),
          uploadAttemptId: crypto.randomUUID(),
        };
      }
    }
    const saved = requireSaved(
      await createPromptDraft(
        { pid: projectID },
        { expected_revision: 0, draft: draftRequest(value) },
        { headers: { "Idempotency-Key": crypto.randomUUID() } },
      ),
    );
    onOpen(saved.draft_id);
  }
  async function resolveDraftConflict(useLocal: boolean) {
    if (!serverConflict) return;
    const result = reconcileLabels(
      useLocal ? draft : serverConflict.draft,
      serverConflict.draft,
      draft,
    );
    const body = {
      expected_revision: serverConflict.revision,
      draft: draftRequest(result.draft),
    };
    const identity = "draft-resolution:" + canonical(body);
    const key = resolveKeys.current.get(identity) ?? crypto.randomUUID();
    resolveKeys.current.set(identity, key);
    await savePromptDraft(
      { pid: projectID, id: serverConflict.draft_id },
      body,
      { headers: { "Idempotency-Key": key } },
    );
    onOpen(serverConflict.draft_id);
  }
  const textOnlyAudio =
    seed.capability === "audio" && draft.mode === "text2audio";
  const motionInput = seed.creationType === "motion";
  const hidePrompt =
    motionInput ||
    draft.mode === "video_translation" ||
    draft.mode === "image_layers";
  const creativeType = seed.creationType ?? seed.capability;
  const pairedReferences =
    inConversation && (creativeType === "avatar" || creativeType === "motion");
  const frameSlots =
    directVideo && draft.mode === "image2video" && model
      ? (["first_frame", "last_frame"] as const).filter((role) =>
          model.input_roles?.includes(role),
        )
      : undefined;
  const directSkillKind =
    !canvas &&
    presentation !== "assistant" &&
    (creativeType === "image" || creativeType === "video")
      ? creativeType
      : undefined;
  const requestDirectSkill = () => {
    if (session && !session.composing && !frozen && !pending)
      setSkillSource(session.snapshot().draft);
  };
  const openSkill =
    onSkillShortcut ??
    (directSkillKind && !pending ? requestDirectSkill : undefined);
  const typeHint =
    entryLayout || presentation === "canvas"
      ? creationTypes.find((item) => item.id === creativeType)?.placeholder
      : undefined;
  const canvasImage = presentation === "canvas" && seed.capability === "image";
  const canvasHint = canvasImage
    ? supportsSubjectMedia(model, "subject", "image")
      ? "上传参考图、输入文字或 @ 主体，描述你想生成的图片"
      : "上传参考图、输入文字或 @ 参考内容，描述你想生成的图片"
    : canvasText
      ? "描述你想写什么。添加文字、图像、视频或音频作为参考。"
      : presentation === "canvas" && seed.capability === "video"
        ? "上传参考素材、输入文字或 @ 参考内容，描述你想生成的视频。"
        : undefined;
  const shortcutHint = promptPlaceholder
    ? undefined
    : presentation === "home" && directSkillKind
      ? typeHint
      : canvasHint;
  const [beforeMention, afterMention] = shortcutHint?.split("@") ?? [];
  const insertMention = () => {
    if (!session || session.composing || frozen || suspended) return;
    session.editor
      .chain()
      .focus(undefined, { scrollIntoView: false })
      .insertContent("@")
      .run();
  };
  const promptControl = (
    <div
      hidden={hidePrompt}
      aria-hidden={hidePrompt || undefined}
      className={hidePrompt ? "hidden" : "contents"}
    >
      <PromptEditor
        onSkillShortcut={openSkill}
        editable={!suspended && (!frozen || session?.composing === true)}
        className={cn(
          entryLayout
            ? "max-h-[22.5rem] min-h-(--creation-prompt-min-height) overflow-y-auto"
            : compact
              ? "min-h-16"
              : "min-h-24",
          presentation !== "canvas" &&
            !entryLayout &&
            "max-h-80 overflow-y-auto",
        )}
        placeholder={
          promptPlaceholder ??
          (seed.creationType === "music"
            ? draft.mode === "music_song" &&
              draft.params.music_input === "lyrics"
              ? "填写歌词。"
              : "描述曲风、情绪与节奏。"
            : seed.creationType === "avatar"
              ? "描述表情、姿态与动作（可选）。"
              : draft.mode === "omni_audio"
                ? "描述角色、台词、音效与时间段，@ 引用音频。"
                : textOnlyAudio
                  ? presentation === "canvas"
                    ? "请输入你想生成的说话内容"
                    : "输入需要朗读的文字。"
                  : presentation === "assistant"
                    ? "描述任务，@ 引用素材"
                    : (canvasHint ?? typeHint))
        }
        placeholderContent={
          afterMention ? (
            <>
              {beforeMention}
              <PromptShortcutButton
                aria-label="引用参考"
                disabled={frozen || suspended || !session}
                onClick={insertMention}
              >
                @
              </PromptShortcutButton>
              {afterMention}
            </>
          ) : undefined
        }
        resolveGeneration={compact ? resolveReferenceGeneration : undefined}
        contextKey={contextKey}
        replicaId={replicaId}
        draft={initialDraft}
        collaboration={canvas?.collaboration}
        onDispose={() => {
          ownerSessionCleanup.current?.();
          ownerSessionCleanup.current = undefined;
        }}
        onReady={(value) => {
          sessionRef.current = value;
          setSession(value);
          ownerSessionCleanup.current?.();
          ownerSessionCleanup.current =
            canvas?.onSession?.(value, snapshot.draft) || undefined;
          const current = value.snapshot();
          latest.current = current;
          setDraft(current.draft);
          setSeq(current.localSeq);
          publishedCanvasSeq.current = current.localSeq;
        }}
        onChange={changed}
        onRequestSave={() =>
          void run(async () => {
            await flush();
          })
        }
        onRequestSubmit={() => void getQuote()}
      />
    </div>
  );
  async function adoptDrivingAudio(id: string) {
    if (!session || frozen) throw new Error("请先完成当前提交。");
    const preview = await getMediaPreview({ pid: projectID, asset_id: id });
    const asset = preview.asset;
    if (
      !asset ||
      asset.project_id !== projectID ||
      asset.kind !== "audio" ||
      !asset.duration_ms ||
      asset.duration_ms >= 60000
    )
      throw new Error("请选择少于 60 秒的项目音频。");
    const binding = mediaBinding(asset, "driving_audio");
    const old = session
      .snapshot()
      .draft.references.find((r) => r.role === "driving_audio");
    if (old) session.replaceReference(old.id, binding);
    else session.insertReferences([binding]);
    await flush();
  }
  async function useVoice(selection: VoiceSelection) {
    if (!session || frozen) throw new Error("请先完成当前提交。");
    const mode = selection.kind === "system" ? "text2audio" : "omni_audio";
    const before = session.snapshot().draft;
    if (inConversation && mode === "text2audio" && before.references.length)
      throw new Error("使用文本朗读音色前，请先移除全能配音参考。");
    if (!before.modelVersion && before.mode !== mode) {
      // Choosing an input mode is valid before any supplier model is available.
      // The server still requires a verified release before quoting generation.
      session.adoptDraft({ ...before, mode });
    } else if (before.mode && before.mode !== mode) {
      const next = models.find((m) => modelAvailableForMode(m, mode));
      if (!next?.current_version?.id)
        throw new Error(
          mode === "omni_audio"
            ? "音色已保留。启用全能配音模型后可以引用。"
            : "音色已保留。启用文字配音模型后可以使用。",
        );
      await selectMode(next.current_version.id, mode);
      if (session.snapshot().draft.mode !== mode)
        throw new Error("请先完成配音模式切换。");
    }
    if (selection.kind === "system")
      session.updateParams({
        ...session.snapshot().draft.params,
        speaker: selection.voice.id,
      });
    else {
      const preview = await getMediaPreview({
        pid: projectID,
        asset_id: selection.voice.asset_id,
      });
      if (
        !preview.asset ||
        preview.asset.project_id !== projectID ||
        preview.asset.kind !== "audio" ||
        preview.asset.revision !== selection.voice.asset_revision
      )
        throw new Error("参考音色已变化，请重新创建或选择。");
      const current = session.snapshot().draft.references;
      if (
        current.some((r) => r.mediaKind === "image") ||
        current.filter((r) => r.mediaKind === "audio").length >= 3
      )
        throw new Error("全能配音最多引用三段音频，不能与图片混用。");
      session.insertReferences([
        mediaBinding(preview.asset, "reference_audio"),
      ]);
    }
    await flush();
    setVoiceLibraryOpen(false);
  }
  const voiceControls =
    seed.creationType === "audio" ? (
      <>
        <Button
          variant={inConversation ? "ghost" : "outline"}
          size="sm"
          data-size={inConversation ? "toolbar" : undefined}
          disabled={frozen}
          onClick={() => setVoiceLibraryOpen(true)}
          ref={voiceLibraryButton}
        >
          音色库
        </Button>
        {voiceLibraryOpen && (
          <VoiceLibrary
            ownerKey={contextKey}
            key={contextKey}
            projectID={projectID}
            onClose={() => setVoiceLibraryOpen(false)}
            onSelect={useVoice}
            onRestoreFocus={() => voiceLibraryButton.current?.focus()}
          />
        )}
      </>
    ) : seed.creationType === "avatar" ? (
      <AvatarTextDrive
        key={contextKey}
        projectID={projectID}
        contextKey={contextKey}
        disabled={frozen}
        onAdopt={adoptDrivingAudio}
      />
    ) : null;
  const canvasActions = canvasText
    ? [
        ...(model
          ? [
              {
                label: "生成设置",
                icon: SlidersHorizontal,
                onSelect: () => setTextSettingsOpen(true),
              },
            ]
          : []),
        { label: "提及素材或主体", icon: AtSign, onSelect: insertMention },
      ]
    : presentation === "canvas" && onSkillShortcut
      ? [
          {
            label: "使用创作技能",
            icon: WandSparkles,
            onSelect: onSkillShortcut,
          },
        ]
      : undefined;
  const referenceControls =
    renderReferenceControls && session ? (
      renderReferenceControls({
        session,
        draft,
        disabled: frozen || suspended || pending,
      })
    ) : session &&
      (!textOnlyAudio ||
        (presentation === "canvas" &&
          (draft.references.length > 0 ||
            !!canvas?.incomingSources?.length))) ? (
      <ReferenceControls
        session={session}
        draft={draft}
        projectID={projectID}
        model={model}
        disabled={frozen}
        authorized={sourceReady}
        compact={compact}
        canvasLayout={presentation === "canvas"}
        onStartReferenceSelection={canvas?.onStartReferenceSelection}
        canvasImage={canvasImage}
        home={entryLayout && !pairedReferences && !frameSlots?.length}
        frameSlots={frameSlots}
        assistant={presentation === "assistant"}
        canvasSources={canvas?.referenceSources ?? referenceSources}
        canvasSubjectSources={canvas?.subjectSources ?? subjectSources}
        incomingSources={canvas?.incomingSources}
        onDisconnect={canvas?.onDisconnect}
        onMotion={canvas?.onMotion}
        canvasActions={canvasActions}
      />
    ) : null;
  const collaborativeNegativeField =
    canvas?.collaboration && model
      ? (() => {
          try {
            return fieldsForMode(
              model.current_version?.param_schema,
              draft.mode ?? "",
            ).find(
              (f) =>
                f.field === "negative_prompt" && !f.enum && f.type === "string",
            );
          } catch {
            return undefined;
          }
        })()
      : undefined;
  const parameterFields = model
    ? (() => {
        try {
          return fieldsForMode(
            model.current_version?.param_schema,
            draft.mode ?? "",
          );
        } catch {
          return [];
        }
      })()
    : [];
  const compactVisual =
    compact && (seed.capability === "image" || seed.capability === "video");
  const visibleFields = !compactVisual
    ? parameterFields
    : parameterFields.filter(
        (field) =>
          ["aspect_ratio", "ratio", "size", "resolution"].includes(
            field.field,
          ) ||
          (entryLayout &&
            seed.capability === "image" &&
            ["background", "quality"].includes(field.field)) ||
          (seed.capability === "video" &&
            generationDurationScale(field) !== undefined) ||
          (field.required && field.default === undefined),
      );
  const durationField =
    compact &&
    (seed.capability === "video" ||
      (inConversation && creativeType === "music"))
      ? visibleFields.find(
          (field) => generationDurationScale(field) !== undefined,
        )
      : undefined;
  const backgroundField =
    entryLayout && creativeType === "image"
      ? visibleFields.find((field) => field.field === "background")
      : undefined;
  const qualityField =
    entryLayout && seed.capability === "image"
      ? visibleFields.find((field) => field.field === "quality" && field.enum)
      : undefined;
  const generalFields = visibleFields.filter(
    (field) =>
      field.field !== "output_count" &&
      field !== durationField &&
      field !== backgroundField &&
      field !== qualityField &&
      (!collaborativeNegativeField || field.field !== "negative_prompt"),
  );
  const maxOutputs = Number(model?.current_version?.limits?.max_outputs ?? 1);
  const composition =
    canvasImage &&
    canvas?.preferredRatio &&
    canvas.compositionRatio &&
    generalFields.some((f) => f.field === "size" && tieredImageSize(f.enum))
      ? { ratio: canvas.preferredRatio, change: canvas.compositionRatio }
      : undefined;
  const parameterControls = model ? (
    <>
      <GenerationParameters
        fields={generalFields}
        composition={composition}
        includeOutputCount={
          !compact ||
          (canvasText &&
            (outputCountLimit(maxOutputs) > 1 ||
              (draft.params.output_count ?? 1) !== 1))
        }
        params={draft.params}
        maxOutputs={maxOutputs}
        disabled={frozen}
        compact={compact}
        onChange={(params) => session?.updateParams(params)}
      />
      {collaborativeNegativeField ? (
        <Field data-disabled={frozen}>
          <FieldLabel htmlFor={`${formFieldId}-negative`}>
            {collaborativeNegativeField.label}
          </FieldLabel>
          <TextIntentInput
            id={`${formFieldId}-negative`}
            disabled={frozen}
            value={String(draft.params.negative_prompt ?? "")}
            onEdit={(value, edit) =>
              session?.updateTextParam("negative_prompt", value, edit)
            }
            onHistory={(direction) =>
              canvas?.collaboration?.history[direction]()
            }
            onCompositionState={(active) =>
              canvas?.collaboration?.composition(active, "negative_prompt")
            }
          />
        </Field>
      ) : null}
    </>
  ) : null;
  const issuesPanel =
    issues.length > 0 ? (
      compact ? (
        <FeedbackToast
          message={issues.join("；")}
          action={
            model
              ? {
                  label: "检查参数",
                  onClick: () =>
                    setConversion({
                      seq,
                      params: compatibleParams(draft, model),
                    }),
                }
              : undefined
          }
        />
      ) : (
        <div className="rounded border p-3 text-sm">
          <Typeset>输入保留在草稿中，以下问题会阻止生成：</Typeset>
          <ul className="list-inside list-disc">
            {issues.map((issue, i) => (
              <li key={i}>{issue}</li>
            ))}
          </ul>
          {model && (
            <Button
              variant="outline"
              disabled={frozen}
              onClick={() =>
                setConversion({ seq, params: compatibleParams(draft, model) })
              }
            >
              检查参数转换
            </Button>
          )}
        </div>
      )
    ) : null;
  const needsQuoteRefresh =
    quoteExpired || recoveredChanged || (quote !== null && quoteSeq !== seq);
  const quotedBudget = activeQuote?.available_micros;
  const insufficientProjectBudget =
    typeof quotedBudget === "number" &&
    Number.isSafeInteger(quotedBudget) &&
    quotedBudget >= 0 &&
    typeof activeQuote?.quote_micros === "number" &&
    quoteAmountKnown &&
    quotedBudget < activeQuote.quote_micros;
  const quoteNotice = confirmUnknown
    ? "请核对原请求。"
    : needsQuoteRefresh
      ? quoteExpired
        ? "报价已过期，请重新检查费用。"
        : "内容已更改，请更新费用。"
      : activeQuote?.confirmable === false
        ? (creditBlockMessage(activeQuote.quote_detail?.wallet_block) ??
          (
            {
              commercial_price_unavailable: "该模型暂不可用，请更换模型。",
              payer_changed: "付款账户已变更。",
            } as Record<string, string>
          )[String(activeQuote.quote_detail?.wallet_block)] ??
          (insufficientProjectBudget
            ? "项目预算不足，请调整数量或联系管理员。"
            : "当前报价暂不可确认，请检查项目预算或更新费用。"))
        : "";
  const submissionButtons = current.submission ? (
    <>
      {current.submission.state === "accepted" ? (
        <Button
          disabled={pending}
          onClick={() => void resolve("acknowledge_result")}
        >
          继续创作
        </Button>
      ) : confirmUnknown ? (
        <Button disabled={pending} onClick={() => void reconcileConfirmation()}>
          核对状态
        </Button>
      ) : error ? (
        <Button
          disabled={pending}
          onClick={() =>
            void run(async () => {
              await discover();
            })
          }
        >
          核对状态
        </Button>
      ) : (
        <>
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() => void resolve("discard_quote")}
          >
            取消
          </Button>
          <Button
            disabled={
              pending ||
              !!pendingMode ||
              issues.length > 0 ||
              !sourceReady ||
              (!needsQuoteRefresh &&
                (activeQuote?.confirmable !== true || !quoteAmountKnown))
            }
            onClick={() =>
              void (needsQuoteRefresh ? refreshQuote() : confirm())
            }
          >
            {needsQuoteRefresh ? "更新费用" : "确认生成"}
          </Button>
        </>
      )}
    </>
  ) : null;
  const submissionPanel = current.submission && (
    <div className="flex flex-col gap-4" aria-label="生成确认">
      {current.submission.state === "accepted" ? (
        <Typeset variant="muted">已提交生成</Typeset>
      ) : (
        <>
          <QuoteCostDetail
            amount={activeQuote?.quote_micros}
            detail={activeQuote?.quote_detail}
            summaryOnly
          />
          {quoteNotice && (
            <Typeset variant="muted" role="status">
              {quoteNotice}
            </Typeset>
          )}
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {submissionButtons}
      </div>
    </div>
  );
  if (suspended && compact)
    return (
      <FeedbackToast
        message="请重新核验登录状态，本地草稿已保留"
        action={{ label: "重新核验", onClick: () => onOpen(snapshot.draft_id) }}
      />
    );
  if (suspended)
    return (
      <ContentState
        state="error"
        title="请重新核验登录状态"
        description="本地草稿已保留。"
        actions={
          <Button onClick={() => onOpen(snapshot.draft_id)}>
            重新核验并找回草稿
          </Button>
        }
      />
    );
  const modelControl = modelError ? (
    <Button
      variant="ghost"
      size="sm"
      data-size="toolbar"
      aria-label="重试模型目录"
      data-model-picker-trigger=""
      disabled={reloadingModels || frozen}
      onClick={() => void retryModels()}
    >
      <RefreshCw data-icon="inline-start" />
      {reloadingModels ? "正在读取模型…" : "重试模型"}
    </Button>
  ) : (
    <ModelPicker
      textTrigger={presentation === "canvas"}
      mode={directVideo || matchReferences ? undefined : draft.mode}
      models={modelChoices}
      unavailableLabel={referenceProblem}
      value={draft.modelVersion}
      disabled={frozen || !session}
      onOpen={() => void retryModels()}
      onSelect={(target) => {
        if (target.current_version?.id)
          void selectMode(
            target.current_version.id,
            referenceMode(
              {
                ...draft,
                modelVersion: target.current_version.id,
              },
              target,
              directVideo,
            ) ?? "",
          );
      }}
    />
  );

  const audioVariants =
    creativeType === "music"
      ? model
        ? availableModelModes(model)
        : ["music_song", "music_instrumental"]
      : creativeType === "audio"
        ? Array.from(new Set(models.flatMap(availableModelModes))).filter(
            (mode) =>
              [
                "omni_audio",
                "text2audio",
                "video_dubbing",
                "video_translation",
                "audio_separation",
              ].includes(mode),
          )
        : undefined;
  const audioModeControl = !!audioVariants?.length && (
    <GenerationModeSelect
      label={creativeType === "music" ? "音乐模式" : "音频模式"}
      value={draft.mode ?? audioVariants[0]}
      options={audioVariants.map((mode) => ({
        mode,
        disabled:
          (mode === "text2audio" && draft.references.length > 0) ||
          (!!draft.modelVersion &&
            !models.some((entry) => modelAvailableForMode(entry, mode))),
      }))}
      disabled={!session || frozen || pending || !!pendingMode}
      onChange={(mode) => {
        if (!session) return;
        const next =
          model && modelAvailableForMode(model, mode)
            ? model
            : models.find((entry) => modelAvailableForMode(entry, mode));
        if (next?.current_version?.id)
          void selectMode(next.current_version.id, mode);
        else if (!draft.modelVersion)
          session.adoptDraft({ ...session.snapshot().draft, mode });
      }}
    />
  );
  const imageModeControl =
    creativeType === "image" &&
    model?.current_version?.id &&
    availableModelModes(model).includes("image_layers") ? (
      <GenerationModeSelect
        label="图像模式"
        value={draft.mode ?? "text2image"}
        options={availableModelModes(model).map((mode) => ({ mode }))}
        disabled={!session || frozen || pending || !!pendingMode}
        onChange={(mode) => {
          if (model.current_version?.id)
            void selectMode(model.current_version.id, mode);
        }}
      />
    ) : null;
  const videoModes = directVideo ? availableModelModes(model) : [];
  const referenceVariant = videoModes.includes("omni_reference")
    ? "omni_reference"
    : "text2video";
  // An empty all-reference composer is submitted through the text-only contract.
  const displayedVideoMode =
    !draft.mode || draft.mode === "text2video" ? referenceVariant : draft.mode;
  const frameModeAvailable =
    videoModes.includes("image2video") &&
    model?.input_roles?.includes("first_frame");
  const videoReferenceControl =
    videoModes.length > 1 && model ? (
      <GenerationModeSelect
        label="视频参考模式"
        value={displayedVideoMode}
        options={[
          ...(videoModes.includes(referenceVariant)
            ? [
                {
                  mode: referenceVariant,
                  disabled: draft.references.some(
                    (ref) =>
                      ref.role === "first_frame" || ref.role === "last_frame",
                  ),
                },
              ]
            : []),
          ...(frameModeAvailable
            ? [
                {
                  mode: "image2video",
                  label: model.input_roles?.includes("last_frame")
                    ? "首尾帧"
                    : "首帧",
                  disabled: draft.references.some(
                    (ref) =>
                      ref.role !== "first_frame" && ref.role !== "last_frame",
                  ),
                },
              ]
            : []),
          ...videoModes
            .filter((mode) => mode === "video_edit" || mode === "video_extend")
            .map((mode) => ({
              mode,
              disabled: draft.references.some(
                (ref) =>
                  ref.role === "first_frame" || ref.role === "last_frame",
              ),
            })),
        ]}
        disabled={!session || frozen || pending || !!pendingMode}
        onChange={(mode) => {
          if (model.current_version?.id)
            void selectMode(model.current_version.id, mode);
        }}
      />
    ) : null;
  const toolbarParameters = (
    <GenerationToolbarParameters
      compositionRatio={composition?.ratio}
      enabled={!!model}
      disabled={!session || frozen}
      params={draft.params}
      maxOutputs={maxOutputs}
      showOutputCount={
        entryLayout || !compactVisual || seed.capability !== "video"
      }
      combined={presentation === "canvas" && compactVisual}
      outputUnit={
        (entryLayout || canvasImage) && seed.capability === "image"
          ? "张"
          : undefined
      }
      duration={durationField}
      durationLabel={creativeType === "music" ? "音乐时长" : "视频时长"}
      background={backgroundField}
      quality={qualityField}
      showParameters={generalFields.length > 0 || !!collaborativeNegativeField}
      onChange={(params) => session?.updateParams(params)}
    >
      {parameterControls}
    </GenerationToolbarParameters>
  );

  const editorLabel =
    seed.creationType === "music"
      ? "音乐创作编辑器"
      : seed.creationType === "avatar"
        ? "数字人创作编辑器"
        : seed.creationType === "motion"
          ? "动作模仿创作编辑器"
          : textOnlyAudio
            ? "音频创作编辑器"
            : "多参考创作编辑器";
  const result = task &&
    !((presentation === "home" || inConversation) && onOperationReady) &&
    presentation !== "canvas" &&
    presentation !== "assistant" && (
      <TaskDetail
        projectID={projectID}
        id={task}
        presentation={compact ? "inline" : "default"}
        onAdopt={onAdopt}
        adoptLabel={adoptLabel}
        taskName={inlineTaskName}
        onAdoptText={onAdoptText}
      />
    );
  return (
    <div
      role="region"
      aria-label={editorLabel}
      data-presentation={presentation}
      data-creation-type={creativeType}
      className={cn(
        "mx-auto flex w-full max-w-[var(--conversation-column,64rem)] min-w-0 flex-col gap-4",
        compact && "gap-2",
        presentation === "canvas" && !!canvasToolbar && "gap-0",
      )}
    >
      {directSkillKind && skillSource && (
        <PromptSkillDialog
          ownerKey={contextKey}
          projectID={projectID}
          kind={directSkillKind}
          source={skillSource}
          writable={!frozen && !pending}
          onClose={() => setSkillSource(null)}
          onApply={(next) => {
            if (
              !session ||
              frozen ||
              pending ||
              canonical(session.snapshot().draft) !== canonical(skillSource)
            )
              throw new Error("草稿已变化，请重新打开技能并核对提示词。");
            if (!session.adoptDraft(next))
              throw new Error("提示词未能写入当前草稿。");
            setSkillSource(null);
          }}
        />
      )}
      {entryLayout && result}
      {canvasText && model && textSettingsOpen && (
        <Dialog open onOpenChange={setTextSettingsOpen}>
          <DialogContent
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            aria-describedby={undefined}
            className="max-h-[80dvh] overflow-y-auto sm:max-w-sm"
            onCloseAutoFocus={(event) => {
              if (!session || session.editor.isDestroyed) return;
              event.preventDefault();
              session.editor.view.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>生成设置</DialogTitle>
            </DialogHeader>
            {parameterControls}
            {!current.submission && (
              <GenerationCredits preview={creditPreview} display="details" />
            )}
          </DialogContent>
        </Dialog>
      )}
      {canvasToolbar}
      {!compact && (
        <div className="flex flex-wrap items-center gap-2">
          <Typeset as="span" variant="muted" role="status">
            {canvas ? "随画布保存" : saveState} · r{revision}
          </Typeset>
          <Button
            variant="outline"
            disabled={pending || (entryLayout && frozen)}
            onClick={() =>
              void run(async () => {
                await flush();
              })
            }
          >
            保存草稿
          </Button>
          {!canvas && (
            <Button
              variant="ghost"
              disabled={pending || frozen}
              onClick={() => void loadDrafts()}
            >
              找回草稿
            </Button>
          )}
        </div>
      )}
      {draftsLoaded && !compact && (
        <div className="rounded border p-3" aria-label="服务端草稿">
          <div className="flex items-center justify-between gap-2">
            <Typeset variant="muted">
              {drafts.length ? "选择要恢复的草稿" : "暂无保存草稿"}
            </Typeset>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDraftsLoaded(false)}
            >
              收起草稿
            </Button>
          </div>
          {draftCursor && (
            <Button
              onClick={() =>
                void run(async () => {
                  const page = await listPromptDrafts({
                    pid: projectID,
                    cursor: draftCursor,
                  });
                  setDrafts((v) => [
                    ...v,
                    ...(page.items ?? []).filter(
                      (d) => !d.draft?.params?.studio_v1_0,
                    ),
                  ]);
                  setDraftCursor(page.next_cursor);
                })
              }
            >
              更多草稿
            </Button>
          )}
          {drafts.map((d) => (
            <Button
              key={d.draft_id}
              variant="ghost"
              disabled={frozen || pending}
              onClick={() =>
                void run(async () => {
                  await flush();
                  onOpen(d.draft_id!);
                })
              }
            >
              草稿 {d.draft_id?.slice(0, 8)} · r{d.revision}
            </Button>
          ))}
        </div>
      )}
      {branches.length > 0 && (
        <div className="space-y-2 rounded border p-3">
          <Typeset>
            发现 {branches.length} 份本地分支；请选择，不会自动覆盖。
          </Typeset>
          {branches.map((b) => (
            <div key={b.replicaId} className="flex flex-wrap gap-2">
              <span>
                {b.inputRecovery
                  ? "登录过期前的文字（参考素材与生成设置需重新选择）"
                  : `分支 ${b.replicaId.slice(0, 8)} · 基线 r${b.serverRevision}`}
              </span>
              <Button disabled={frozen} onClick={() => void recover(b)}>
                恢复此分支
              </Button>
              <Button
                disabled={frozen || !!canvas || b.inputRecovery}
                onClick={() => void run(() => copyDraft(b.snapshot.draft))}
              >
                保留为副本
              </Button>
              <Button
                disabled={frozen}
                variant="ghost"
                onClick={() =>
                  void run(async () => {
                    if (!(await branchJournal.remove(b)))
                      throw new Error("此分支刚有新修改，未删除。请重新读取。");
                    setBranches((v) =>
                      v.filter((x) => x.replicaId !== b.replicaId),
                    );
                  })
                }
              >
                丢弃此分支
              </Button>
            </div>
          ))}
        </div>
      )}
      {presentation === "assistant" ? (
        <ComposerBar role="group" className="min-w-0">
          <div data-slot="composer-editor">{promptControl}</div>
          <ComposerToolbar role="group" aria-label="生成工具">
            {referenceControls}
            {voiceControls}
            {headerActions}
            <ComposerToolbarButton
              aria-label="引用参考"
              size="icon"
              disabled={frozen || !session}
              onClick={insertMention}
            >
              <AtSign />
            </ComposerToolbarButton>
            {modelControl}
            {toolbarParameters}
            <ComposerActions role="group">
              {creditDisplay}
              <ComposerSend
                idle={assistantDisabled}
                streaming={false}
                aria-busy={pending}
                aria-label={
                  current.submission
                    ? current.submission.state === "accepted"
                      ? "继续创作"
                      : "查看报价"
                    : "发送消息"
                }
                title={
                  current.submission?.state === "accepted"
                    ? "继续创作"
                    : current.submission
                      ? "查看费用"
                      : "检查费用并发送"
                }
                disabled={assistantDisabled}
                onClick={() =>
                  current.submission
                    ? current.submission.state === "accepted"
                      ? void resolve("acknowledge_result")
                      : setQuoteReviewOpen(true)
                    : void getQuote()
                }
              />
            </ComposerActions>
          </ComposerToolbar>
        </ComposerBar>
      ) : compact ? (
        <ComposerBar
          role="group"
          data-frame-input={frameSlots?.length ? true : undefined}
          className="min-w-0"
        >
          <div
            className={cn(
              entryLayout ? "creation-ready-body" : "min-w-0",
              presentation === "canvas" && "flex min-h-0 flex-1 flex-col",
            )}
          >
            <ComposerAttachments
              className={
                entryLayout ? "creation-reference-tools" : "items-start"
              }
            >
              {referenceControls}
              {!inConversation && voiceControls}
              {!entryLayout && headerActions}
            </ComposerAttachments>
            <div
              data-slot="composer-editor"
              className={cn(
                entryLayout
                  ? "creation-ready-prompt"
                  : "min-h-20 w-full flex-1 [&_.tiptap]:min-h-16 [&_.tiptap]:outline-none",
                presentation === "canvas" &&
                  "max-h-80 min-h-0 [scrollbar-width:none] overflow-y-auto overscroll-contain",
              )}
            >
              {promptControl}
            </div>
          </div>
          <ComposerToolbar
            role="group"
            aria-label="生成工具"
            className={entryLayout ? "creation-tools" : undefined}
          >
            <div className={entryLayout ? "creation-option-tools" : "contents"}>
              <div
                className={entryLayout ? "creation-primary-tools" : "contents"}
              >
                {entryLayout && headerActions}
                {canvasImage && canvas?.styleControl}
                {modelControl}
              </div>
              {imageModeControl}
              {videoReferenceControl}
              {inConversation && voiceControls}
              {!canvasText && toolbarParameters}
              {entryLayout &&
                model &&
                (seed.capability === "image" ||
                  seed.capability === "video") && (
                  <EffectPresets
                    editor={session?.editor}
                    disabled={frozen || pending}
                  />
                )}
              {audioModeControl ??
                (seed.creationType === "music" ? (
                  <Typeset as="span" variant="caption" className="px-2">
                    {creationModeLabel(draft.mode ?? "music_song")}
                  </Typeset>
                ) : seed.creationType === "audio" ? (
                  <Typeset as="span" variant="caption" className="px-2">
                    {creationModeLabel(draft.mode ?? "text2audio")}
                  </Typeset>
                ) : (
                  !compactVisual &&
                  !canvasText &&
                  !entryLayout &&
                  draft.mode && (
                    <Badge variant="secondary">
                      {creationModeLabel(draft.mode)}
                    </Badge>
                  )
                ))}
              <div
                className={
                  presentation === "home" && directSkillKind
                    ? "creation-media-shortcuts flex items-center sm:contents"
                    : "contents"
                }
              >
                {presentation === "home" && directSkillKind && (
                  <ComposerToolbarButton
                    aria-label="使用创作技能"
                    className="max-sm:size-11 max-sm:p-0"
                    disabled={frozen || suspended || !session || !openSkill}
                    onClick={openSkill}
                  >
                    <WandSparkles />
                    <span className="max-sm:sr-only">技能</span>
                  </ComposerToolbarButton>
                )}
                {!canvasText &&
                  !textOnlyAudio &&
                  !["avatar", "motion"].includes(seed.creationType ?? "") && (
                    <ComposerToolbarButton
                      aria-label="提及素材或主体"
                      size="icon"
                      disabled={frozen || !session}
                      onClick={insertMention}
                    >
                      <AtSign />
                    </ComposerToolbarButton>
                  )}
              </div>
              {entryLayout && projectControl}
            </div>
            <ComposerActions role="group">
              {creditDisplay}
              {current.submission ? (
                <ComposerToolbarButton
                  size="sm"
                  className="shrink-0"
                  variant="default"
                  disabled={
                    pending ||
                    (canvasSubmission && !settled && !canvasTask.error) ||
                    (!!settledOperations &&
                      current.submission.state === "accepted" &&
                      !settled)
                  }
                  onClick={() => {
                    if (current.submission?.state !== "accepted") {
                      setQuoteReviewOpen(true);
                    } else if (canvasSubmission && !settled) {
                      void canvasTask.mutate();
                    } else if (openAcceptedWorkspace && task) {
                      openAcceptedWorkspace(task, snapshot.draft_id);
                    } else {
                      void resolve("acknowledge_result");
                    }
                  }}
                >
                  {canvasSubmission && !settled ? (
                    canvasTask.error ? (
                      "重新查询"
                    ) : (
                      <>
                        <GenerationStatusIcon task={canvasTask.data} />
                        {canvasTask.data
                          ? generationStatusLabel(canvasTask.data)
                          : "正在读取生成状态"}
                      </>
                    )
                  ) : current.submission.state === "accepted" ? (
                    openAcceptedWorkspace ? (
                      "打开创作"
                    ) : settledOperations && !settled ? (
                      "生成处理中"
                    ) : (
                      "继续创作"
                    )
                  ) : directCanvasSubmission ? (
                    "确认生成"
                  ) : (
                    "查看报价"
                  )}
                </ComposerToolbarButton>
              ) : (
                <ComposerSend
                  idle={quoteDisabled}
                  streaming={false}
                  aria-busy={pending}
                  aria-label={
                    pending
                      ? "正在提交"
                      : directCanvasSubmission
                        ? "生成"
                        : "检查费用"
                  }
                  title={
                    directCanvasSubmission
                      ? "生成"
                      : entryLayout && !canQuote
                        ? (referenceProblem ??
                          issues[0] ??
                          "请等待素材及费用可用")
                        : "检查费用并继续"
                  }
                  disabled={quoteDisabled}
                  onClick={() => void getQuote()}
                />
              )}
            </ComposerActions>
          </ComposerToolbar>
        </ComposerBar>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field data-disabled={frozen || !session}>
              <FieldLabel htmlFor={`${formFieldId}-field-1`}>
                <Typeset as="span">生成模型</Typeset>
              </FieldLabel>
              <Select
                disabled={frozen || !session}
                value={draft.modelVersion ?? ""}
                onValueChange={(selectedValue) => {
                  const m = models.find(
                    (m) => m.current_version?.id === selectedValue,
                  );
                  if (m?.current_version?.id)
                    selectMode(
                      m.current_version.id,
                      availableModelModes(m)[0] ?? "",
                    );
                }}
              >
                <SelectTrigger
                  id={`${formFieldId}-field-1`}
                  aria-label="生成模型"
                  data-model-picker-trigger=""
                  className="w-full"
                >
                  <SelectValue placeholder={"请选择模型"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {models
                      .filter((m) => modelAvailableForMode(m, draft.mode))
                      .map((m) =>
                        m.current_version?.id ? (
                          <SelectItem
                            key={m.id}
                            value={m.current_version?.id}
                            disabled={!modelAvailableForMode(m, draft.mode)}
                          >
                            {m.display_name}
                            {!modelAvailableForMode(m, draft.mode)
                              ? " · 当前不可用"
                              : ""}
                          </SelectItem>
                        ) : null,
                      )}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field data-disabled={frozen || !model || !session}>
              <FieldLabel htmlFor={`${formFieldId}-field-2`}>
                <Typeset as="span">生成模式</Typeset>
              </FieldLabel>
              <Select
                disabled={frozen || !model || !session}
                value={draft.mode ?? ""}
                onValueChange={(selectedValue) =>
                  selectMode(draft.modelVersion!, selectedValue)
                }
              >
                <SelectTrigger
                  id={`${formFieldId}-field-2`}
                  aria-label="生成模式"
                  className="w-full"
                >
                  <SelectValue placeholder={"请选择模式"}>
                    {draft.mode ? creationModeLabel(draft.mode) : undefined}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {availableModelModes(model).map((m) => (
                      <SelectItem key={m} value={m}>
                        {creationModeLabel(m)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </div>
          <ComposerBar role="group" className="min-h-32 [&_.tiptap]:min-h-24">
            {promptControl}
          </ComposerBar>
          {session && (
            <>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  disabled={frozen}
                  onClick={() => session.undo()}
                >
                  撤销
                </Button>
                <Button
                  variant="ghost"
                  disabled={frozen}
                  onClick={() => session.redo()}
                >
                  重做
                </Button>
              </div>
              {referenceControls}
              {voiceControls}
            </>
          )}
          {parameterControls}
        </>
      )}
      {modelError && (
        <FeedbackToast
          message="模型暂不可用"
          attempt={modelRetryAttempt}
          action={{ label: "重试", onClick: () => void retryModels() }}
        />
      )}
      {!compact && issuesPanel}
      {error && <FeedbackToast message={error} />}
      {saveState === "保存冲突" && !canvas && (
        <div className="flex gap-2">
          <Button
            onClick={() =>
              void run(async () =>
                setServerConflict(
                  requireSaved(
                    await readPromptDraft({
                      pid: projectID,
                      id: snapshot.draft_id,
                    }),
                  ),
                ),
              )
            }
          >
            读取服务端版本
          </Button>
          <Button onClick={() => void run(() => copyDraft(draft))}>
            保留当前为副本
          </Button>
        </div>
      )}
      {serverConflict && (
        <Dialog open onOpenChange={() => setServerConflict(null)}>
          <DialogContent>
            <DialogTitle>草稿发生冲突</DialogTitle>
            <DialogDescription>
              服务端 r{serverConflict.revision}
              ；本地正文、引用和参数仍保留。采用服务端会打开新的编辑实例；本地分支继续可找回。
            </DialogDescription>
            <Typeset as="pre" className="max-h-60 overflow-auto text-xs">
              {JSON.stringify(
                { local: draft, server: serverConflict.draft },
                null,
                2,
              )}
            </Typeset>
            <Button
              disabled={pending}
              onClick={() => void run(() => resolveDraftConflict(false))}
            >
              采用服务端
            </Button>
            <Typeset variant="body">
              覆盖前编号调整：
              {reconcileLabels(draft, serverConflict.draft).changes.join(
                "；",
              ) || "无需改号"}
              。原本地分支保留。
            </Typeset>
            <Button
              disabled={pending}
              onClick={() => void run(() => resolveDraftConflict(true))}
            >
              确认编号调整并覆盖此修订
            </Button>
            <Button
              variant="outline"
              onClick={() => void run(() => copyDraft(draft))}
            >
              保留本地副本
            </Button>
          </DialogContent>
        </Dialog>
      )}
      {conversion && (
        <Dialog open onOpenChange={() => setConversion(null)}>
          <DialogContent>
            <DialogTitle>确认参数转换</DialogTitle>
            <DialogDescription>
              仅删除当前模式不认识的参数，并补充默认值。参考素材及角色需在卡片中明确修复；不会自动删除。
            </DialogDescription>
            <Typeset as="pre" className="max-h-64 overflow-auto text-xs">
              {JSON.stringify(
                { before: draft.params, after: conversion.params },
                null,
                2,
              )}
            </Typeset>
            <Button
              disabled={seq !== conversion.seq}
              onClick={() => {
                if (
                  !session?.applyConversion(
                    conversion.seq,
                    conversion.params,
                    draft.references,
                  )
                )
                  setError("输入已变化，请重新检查转换。");
                setConversion(null);
              }}
            >
              应用转换
            </Button>
            <Button variant="outline" onClick={() => setConversion(null)}>
              取消
            </Button>
          </DialogContent>
        </Dialog>
      )}
      {compact ? (
        <Dialog
          open={
            quoteReviewOpen &&
            !!current.submission &&
            current.submission.state !== "accepted"
          }
          onOpenChange={(open) => {
            if (!pending && !confirmUnknown) setQuoteReviewOpen(open);
          }}
        >
          <DialogContent
            data-canvas-no-zoom={presentation === "assistant" || undefined}
            data-canvas-shortcuts-ignore={
              presentation === "assistant" || undefined
            }
            showCloseButton={false}
          >
            <DialogHeader>
              <DialogTitle>确认生成</DialogTitle>
              <DialogDescription asChild>
                <div>
                  <QuoteCostDetail
                    amount={activeQuote?.quote_micros}
                    detail={activeQuote?.quote_detail}
                    summaryOnly
                  />
                </div>
              </DialogDescription>
            </DialogHeader>
            {quoteNotice && (
              <Typeset variant="muted" role="status">
                {quoteNotice}
              </Typeset>
            )}
            <DialogFooter>
              {directCanvasSubmission ? (
                <>
                  <Button
                    variant="ghost"
                    disabled={pending || confirmUnknown}
                    onClick={() => void resolve("discard_quote")}
                  >
                    取消
                  </Button>
                  <Button
                    disabled={
                      pending ||
                      (!confirmUnknown &&
                        (frozen ||
                          !sourceReady ||
                          !!pendingMode ||
                          issues.length > 0 ||
                          (!needsQuoteRefresh &&
                            (!quoteAmountKnown ||
                              activeQuote?.confirmable !== true))))
                    }
                    onClick={() => {
                      if (confirmUnknown) void reconcileConfirmation();
                      else if (needsQuoteRefresh)
                        void run(async () => {
                          await resolveSubmission("discard_quote");
                          await prepareQuote(true);
                        });
                      else void confirm();
                    }}
                  >
                    {confirmUnknown
                      ? "核对状态"
                      : needsQuoteRefresh
                        ? "更新费用"
                        : "确认"}
                  </Button>
                </>
              ) : (
                submissionButtons
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : (
        submissionPanel
      )}
      {!sourceReady && compact && sourceCheck?.key === sourceKey && (
        <FeedbackToast
          message="参考暂时无法核验"
          action={{
            label: "重新核验",
            onClick: () => setSourceEpoch((epoch) => epoch + 1),
          }}
        />
      )}
      {!sourceReady && !compact && (
        <div>
          <Typeset role="status">
            {sourceCheck?.key === sourceKey
              ? "参考已失效或暂时无法核验，请重新选择或重新核验。"
              : "正在核验参考权限与版本…"}
          </Typeset>
          {sourceCheck?.key === sourceKey && (
            <Button
              variant="outline"
              onClick={() => setSourceEpoch((epoch) => epoch + 1)}
            >
              重新核验参考
            </Button>
          )}
        </div>
      )}
      {!compact && !current.submission && (
        <div className="flex items-center justify-end gap-2">
          {creditDisplay}
          <Button
            disabled={
              pending ||
              issues.length > 0 ||
              !!pendingMode ||
              confirmUnknown ||
              !sourceReady
            }
            onClick={() => void getQuote()}
          >
            {pending ? "正在保存并检查…" : "检查费用"}
          </Button>
        </div>
      )}
      {!entryLayout && result}
    </div>
  );
}

function isUnexpiredQuote(expiresAt?: string) {
  return Date.parse(expiresAt ?? "") > Date.now();
}

function sameSource(a: API.InputSource, b?: API.InputSource) {
  return (
    !!b &&
    a.kind === b.kind &&
    (a.kind === "prompt_draft"
      ? a.draft_id === b.draft_id && a.revision === b.revision
      : a.canvas_id === b.canvas_id &&
        a.node_id === b.node_id &&
        a.input_revision === b.input_revision)
  );
}
