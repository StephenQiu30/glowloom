"use client";

import { Typeset } from "@/components/ui/typeset";
import { ScriptPreview, ScriptReading } from "./script-reading";
import styles from "./project-workspace.module.css";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FeedbackToast } from "@/components/feedback/feedback-toast";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import useSWR from "swr";
import {
  ChevronRight,
  Ellipsis,
  FileText,
  FolderClosed,
  Upload,
  ClipboardPaste,
} from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  createScriptFileImport,
  createScriptSource,
  getScriptSource,
  listScriptFileImports,
  listScriptSources,
  updateScriptSource,
  reconcileScriptFileImport,
  retryScriptFileImport,
  cancelScriptFileImport,
} from "@/api/script";
import { uploadMediaAsset } from "@/api/media";
import { isProjectID } from "@/components/projects/project";
import { ContentState } from "@/components/layout/content-state";
import { Item } from "@/components/ui/item";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SceneOccurrences } from "@/components/conversations/scene-occurrences";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Empty,
  EmptyHeader,
  EmptyDescription,
  EmptyMedia,
  EmptyContent,
} from "@/components/ui/empty";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RequestError } from "@/lib/request";
import { liveReadRetry } from "@/lib/read-error";
import type { ScriptExcerpt } from "@/components/conversations/use-conversation";
import {
  ScriptEpisodeDirectory,
  type EpisodeDirectoryProps,
} from "./script-episode-directory";
import type { ReviewEpisode } from "./script-episode-reader";
import { ScriptTabs } from "./script-tabs";
import { scriptSections } from "./script-result";
import { ScriptAnalysisDialog } from "./script-analysis-dialog";
import { useScriptWrite } from "./use-script-write";

const scriptLimit = 100_000;
const documentLimit = 20 * 1024 * 1024;

// A plain text edit must never flatten formatting, attachments or annotations.
function isPlainDocument(doc?: API.RichDocument) {
  return (
    doc?.type === "doc" &&
    !doc.attrs &&
    !doc.marks?.length &&
    doc.content?.every(
      (p) =>
        p.type === "paragraph" &&
        !p.attrs &&
        !p.marks?.length &&
        (p.content ?? []).every(
          (n) =>
            n.type === "text" &&
            !n.marks?.length &&
            !n.attrs &&
            !n.content?.length,
        ),
    )
  );
}

// The script service joins paragraphs with two line breaks.
function documentFromText(text: string): API.RichDocument {
  return {
    type: "doc",
    content: text
      .replace(/\r\n?/g, "\n")
      .split("\n\n")
      .map((line) => ({
        type: "paragraph",
        ...(line ? { content: [{ type: "text", text: line }] } : {}),
      })),
  };
}

const importStatuses = {
  queued: "等待解析",
  running: "正在解析",
  partial: "部分完成",
  succeeded: "已导入",
  failed: "导入失败",
  cancel_requested: "正在取消",
  cancelled: "已取消",
} satisfies Record<API.ImportStatus, string>;

const working = (job: API.ImportJob) =>
  job.status === "queued" ||
  job.status === "running" ||
  job.status === "cancel_requested" ||
  job.reconciliation_requested === true;

export function ScriptPanel({
  active = true,
  projectID,
  owner,
  head,
  writable,
  generatedText,
  initialInput,
  onConsumed,
  episodeReader,
  readerNavigation = 0,
  episodeDirectory,
  assetAction,
  actionsTarget,
  onSourceTitle,
  navigationLocked = false,
  lockedEpisodes = [],
  previewSource,
  onPreviewSource,
  sourceDirectory,
  cardSkills = [],
  onPrepareCards,
  onAnalysis,
  initialExcerpt,
  onChange,
  onLock,
}: {
  active?: boolean;
  projectID: string;
  owner: string;
  head: API.ProjectState;
  writable: boolean;
  generatedText?: string;
  initialInput?: { text: string; file?: File; needsFile?: boolean };
  initialExcerpt?: ScriptExcerpt;
  cardSkills?: API.SkillVersion[];
  onLock: (locked: boolean) => void;
  onChange: () => Promise<unknown>;
  onConsumed?: () => void;
  episodeReader?: (onReview: ReviewEpisode) => ReactNode;
  readerNavigation?: number;
  episodeDirectory?: EpisodeDirectoryProps;
  assetAction?: ReactNode;
  actionsTarget?: HTMLDivElement | null;
  onSourceTitle?: (title?: string) => void;
  navigationLocked?: boolean;
  lockedEpisodes?: API.Episode[];
  previewSource?: string;
  onPreviewSource?: (title?: string) => void;
  sourceDirectory?: HTMLUListElement | null;
  onAnalysis?: (ep: API.Episode, mode: "agent" | "board") => void;
  onPrepareCards?: (
    method: string,
    text: string,
    pin: ScriptExcerpt,
    episode?: undefined,
    label?: string,
  ) => void;
}) {
  const id = useId();
  const [text, setText] = useState(initialInput?.text ?? "");
  const [chosenFile, setFile] = useState(initialInput?.file);
  const [title, setTitle] = useState("");
  const [rights, setRights] = useState(false);
  const [chosenSource, setSelected] = useState(initialExcerpt?.lineage_id);
  const [showImport, setShowImport] = useState(Boolean(initialInput));
  const [mode, setMode] = useState(
    initialInput?.file || initialInput?.needsFile ? "file" : "text",
  );
  const reselectFile = initialInput?.needsFile && !chosenFile;
  const [acceptedIdea, setAcceptedIdea] = useState<string>();
  const newIdea = !!generatedText && generatedText !== acceptedIdea;
  const importing = active && writable && (showImport || newIdea);
  function closeImport() {
    setShowImport(false);
    setAcceptedIdea(generatedText);
    setRights(false);
  }
  function openImport(next: string) {
    setMode(next);
    setRights(false);
    setShowImport(true);
  }
  const file = mode === "file" ? chosenFile : undefined;
  const [showOriginal, setShowOriginal] = useState(false);
  const [previousNavigation, setPreviousNavigation] =
    useState(readerNavigation);
  if (previousNavigation !== readerNavigation) {
    setPreviousNavigation(readerNavigation);
    setShowOriginal(false);
  }
  const [analysis, setAnalysis] = useState<string>();
  const [review, setReview] = useState<{
    episodeId?: string;
    restore?: () => boolean;
  }>();
  const [edit, setEdit] = useState<{
    source: API.SourceDetail;
    version: string;
    revision: number;
    text: string;
    rights: boolean;
  }>();

  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [sourcePage, setSourcePage] = useState(0);
  const write = useScriptWrite();
  const sourceInput = useRef<HTMLTextAreaElement>(null);
  const [excerptError, setExcerptError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    onLock(write.locked);
    return () => onLock(false);
  }, [onLock, write.locked]);
  const headVersion = head.draft_version_id ?? head.adopted_version_id;
  const version = initialExcerpt?.version_id ?? headVersion;
  const revision = head.revision ?? 0;
  const sourceParams = { pid: projectID, version_id: version };
  const sources = useSWR(
    active && version
      ? [owner, projectID, "script-sources", version, sourcePage, pageSize]
      : null,
    () =>
      listScriptSources({
        ...sourceParams,
        after: sourcePage,
        limit: pageSize,
      }),
    liveReadRetry,
  );
  const hasMoreSources =
    sourcePage > 0 || sources.data?.next_position !== undefined;
  const onlySource =
    !hasMoreSources && sources.data?.items?.length === 1
      ? sources.data.items[0]
      : undefined;
  useEffect(() => {
    onSourceTitle?.(onlySource?.title?.trim() || undefined);
    return () => onSourceTitle?.(undefined);
  }, [onSourceTitle, onlySource?.title]);
  const selected = chosenSource ?? sources.data?.items?.[0]?.source_lineage_id;
  const detail = useSWR(
    active && version && selected
      ? [owner, projectID, "source", version, selected]
      : null,
    () => getScriptSource({ ...sourceParams, lineage: selected! }),
    liveReadRetry,
  );
  const [rawID, setRawID] = useState<string>();
  const sourceDetail = detail.data;
  const original = sourceDetail?.plain_text ?? "";
  const readable =
    !!sourceDetail &&
    !initialExcerpt &&
    !edit &&
    (!!previewSource || /^#{1,6}\s/m.test(original));
  const reading = readable && (!sourceDetail?.id || rawID !== sourceDetail.id);
  const first = original.match(/^#\s+([^\n]+)\r?\n/);
  const display =
    first && first[1]?.trim() === (previewSource || sourceDetail?.title)?.trim()
      ? original.slice(first[0].length).trimStart()
      : original;
  const span = sourceDetail?.source_span;
  const assetLocked = lockedEpisodes.some(
    (e) =>
      (e.span_start ?? 0) < (span?.end ?? Infinity) &&
      (e.span_end ?? Infinity) > (span?.start ?? 0),
  );
  useEffect(() => {
    const el = sourceInput.current;
    if (
      !el ||
      !active ||
      !initialExcerpt ||
      detail.data?.id !== initialExcerpt.source_id ||
      selected !== initialExcerpt.lineage_id
    )
      return;
    const chars = Array.from(el.value);
    if (initialExcerpt.end > chars.length) return;
    const start = chars.slice(0, initialExcerpt.start).join("").length;
    el.focus();
    el.setSelectionRange(
      start,
      start +
        chars.slice(initialExcerpt.start, initialExcerpt.end).join("").length,
    );
  }, [initialExcerpt, detail.data?.id, active, selected]);
  const imports = useSWR(
    active ? [owner, projectID, "script-imports"] : null,
    () => listScriptFileImports({ pid: projectID, limit: DEFAULT_PAGE_SIZE }),
    {
      refreshInterval: (value) => (value?.items?.some(working) ? 2000 : 0),
      onSuccess(value) {
        if (
          value.items?.some(
            (job) => (job.latest_script_revision ?? 0) > revision,
          )
        )
          void onChange();
      },
    },
  );
  const count = Array.from(text).length;
  const fileError =
    file &&
    (!/\.(txt|docx|md)$/i.test(file.name) ||
      file.size < 1 ||
      file.size > documentLimit)
      ? "请选择 20 MB 以内的 TXT、DOCX 或 MD 剧本。"
      : "";

  function save() {
    if (
      write.locked ||
      !writable ||
      !rights ||
      (mode === "file" && !file) ||
      fileError ||
      (!file && (!text.trim() || count > scriptLimit || text.includes("\0")))
    )
      return;
    const key = crypto.randomUUID();
    const uploadKey = crypto.randomUUID();
    const base = {
      expected_revision: revision,
      base_version_id: headVersion,
      rights_confirmed: true,
    };
    let assetID: string | undefined;
    void write.submit(async ({ signal }) => {
      const options = { signal, headers: { "Idempotency-Key": key } };
      if (file) {
        if (!assetID) {
          const uploaded = await uploadMediaAsset(
            { pid: projectID },
            { local_review_confirmed: true },
            file,
            {
              signal,
              headers: { "Idempotency-Key": uploadKey },
            },
          );
          if (
            !isProjectID(uploaded.asset?.id) ||
            uploaded.asset.project_id !== projectID ||
            uploaded.asset.kind !== "document"
          )
            throw new RequestError("invalid_receipt");
          assetID = uploaded.asset.id;
        }
        const job = await createScriptFileImport(
          { pid: projectID },
          { ...base, asset_ids: [assetID] },
          options,
        );
        if (!isProjectID(job.id) || job.project_id !== projectID)
          throw new RequestError("invalid_receipt");
        setAnalysis(job.id);
      } else {
        const receipt = await createScriptSource(
          { pid: projectID },
          {
            ...base,
            source_kind: "chapter",
            status: "draft",
            title: title.trim() || "未命名剧本",
            document: documentFromText(text.trim()),
            provenance: {},
          },
          options,
        );
        if (
          !isProjectID(receipt.version_id) ||
          (receipt.script_revision ?? 0) <= revision
        )
          throw new RequestError("invalid_receipt");
      }
      if (signal.aborted) return;
      setRights(false);
      setTitle("");
      setText("");
      setFile(undefined);
      onConsumed?.();
      if (fileInput.current) fileInput.current.value = "";
      closeImport();
      setSelected(undefined);
      setSourcePage(0);
      void imports.mutate();
      void onChange();
    });
  }

  function saveEdit() {
    if (
      !edit ||
      !writable ||
      assetLocked ||
      !edit.rights ||
      !isProjectID(edit.source.source_lineage_id) ||
      !edit.text.trim() ||
      Array.from(edit.text).length > scriptLimit ||
      edit.text.includes("\0")
    )
      return;
    const lineage = edit.source.source_lineage_id;
    const key = crypto.randomUUID();
    void write.submit(async ({ signal }) => {
      const receipt = await updateScriptSource(
        { pid: projectID, lineage },
        {
          base_version_id: edit.version,
          expected_revision: edit.revision,
          // Published plain text separates paragraph nodes with two newlines.
          document: documentFromText(edit.text),
          source_kind: edit.source.source_kind,
          status: edit.source.status,
          title: edit.source.title,
          rights_confirmed: true,
          provenance: edit.source.provenance ?? {},
        },
        { signal, headers: { "Idempotency-Key": key } },
      );
      if (
        !isProjectID(receipt.version_id) ||
        (receipt.script_revision ?? 0) < edit.revision
      )
        throw new RequestError("invalid_receipt");
      if (signal.aborted) return;
      setEdit(undefined);
      await onChange();
    });
  }

  function control(
    job: API.ImportJob,
    action: "retry" | "cancel" | "reconcile",
  ) {
    if (
      !writable ||
      write.locked ||
      !job.can_control ||
      !isProjectID(job.id) ||
      !Number.isSafeInteger(job.revision)
    )
      return;
    const params = { pid: projectID, id: job.id };
    const key = crypto.randomUUID();
    const send = {
      retry: retryScriptFileImport,
      cancel: cancelScriptFileImport,
      reconcile: reconcileScriptFileImport,
    }[action];
    void write.submit(async ({ signal }) => {
      const result = await send(
        params,
        { expected_revision: job.revision },
        { signal, headers: { "Idempotency-Key": key } },
      );
      if (result.id !== job.id || result.project_id !== projectID)
        throw new RequestError("invalid_receipt");
      void imports.mutate();
    });
  }

  const sourceRows = (sources.data?.items ?? []).flatMap((source) => {
    const id = source.source_lineage_id;
    return isProjectID(id) ? [{ id, title: source.title || "未命名来源" }] : [];
  });
  const sourceSelectionLocked = !!edit || write.locked;
  const readingEpisodes = Boolean(
    episodeReader && !showOriginal && !previewSource && !showImport,
  );
  const canToggleImport = writable;
  const scriptActions = active &&
    headVersion &&
    (canToggleImport || episodeReader || headVersion) && (
      <>
        {!assetAction && (
          <Button
            variant="secondary"
            disabled={sourceSelectionLocked || navigationLocked}
            onClick={() => setAnalysis("open")}
          >
            剧本解析
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="secondary"
              size="icon"
              aria-label="更多剧本操作"
              disabled={sourceSelectionLocked || navigationLocked}
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              {assetAction && (
                <DropdownMenuItem onSelect={() => setAnalysis("open")}>
                  查看分集解析
                </DropdownMenuItem>
              )}
              {headVersion && (
                <DropdownMenuItem onSelect={() => setReview({})}>
                  出场核对
                </DropdownMenuItem>
              )}
              {canToggleImport && (
                <DropdownMenuItem
                  onSelect={() => openImport(chosenFile ? "file" : "text")}
                >
                  导入剧本
                </DropdownMenuItem>
              )}
              {episodeReader && (
                <DropdownMenuItem
                  onSelect={() => setShowOriginal(readingEpisodes)}
                >
                  {readingEpisodes ? "查看原稿" : "查看分集正文"}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {assetAction}
      </>
    );
  const writeFeedback = write.error && (
    <FeedbackToast
      message={write.error}
      action={
        write.unknown
          ? {
              label: "重试原操作",
              onClick: () => {
                if (!write.pending) void write.submit();
              },
            }
          : {
              label: "刷新剧本版本",
              onClick: () => void onChange(),
            }
      }
    />
  );
  return (
    <div
      className={styles.scriptGrid}
      data-has-script={!!headVersion || undefined}
    >
      {actionsTarget && createPortal(scriptActions, actionsTarget)}
      {active &&
        headVersion &&
        !importing &&
        analysis &&
        (analysis === "open" ||
          imports.data?.items?.some(
            (job) =>
              job.id === analysis &&
              job.latest_version_id === headVersion &&
              job.status === "succeeded",
          )) && (
          <ScriptAnalysisDialog
            key={owner + projectID + headVersion}
            pid={projectID}
            owner={owner}
            head={head}
            vid={headVersion}
            writable={writable}
            refresh={async () => onChange()}
            close={() => setAnalysis(undefined)}
            proceed={onAnalysis}
          />
        )}
      {review && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setReview(undefined);
          }}
        >
          <DialogContent
            className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
            onCloseAutoFocus={(event) => {
              if (review.restore?.()) event.preventDefault();
            }}
            aria-describedby={undefined}
          >
            <DialogHeader>
              <DialogTitle>出场核对</DialogTitle>
            </DialogHeader>
            <SceneOccurrences
              key={owner + projectID}
              pid={projectID}
              initialEpisodeId={review.episodeId}
              writable={writable}
              onUpdated={() => {
                void onChange();
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {!version && (
        <Tabs
          defaultValue="故事设定"
          className="col-span-full min-w-0 border-t pt-5"
        >
          <ScriptTabs />
          <Empty className="min-h-64 self-stretch border-0">
            <EmptyHeader>
              <EmptyMedia>
                <FileText className="size-10 -rotate-6 text-muted-foreground/60" />
              </EmptyMedia>
              {scriptSections.map((name, i) => (
                <TabsContent key={name} value={name}>
                  <EmptyDescription>
                    {writable
                      ? [
                          "你可以和 AI 聊聊剧本思路，或导入已有剧本",
                          "确认分集后，在这里浏览每集提要与场景",
                          "上传剧本或粘贴文本后，在这里按集阅读",
                        ][i]
                      : "暂无剧本"}
                  </EmptyDescription>
                </TabsContent>
              ))}
            </EmptyHeader>
            {writable && (
              <EmptyContent className="flex-row flex-wrap justify-center">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={navigationLocked}
                  onClick={() => openImport("file")}
                >
                  <Upload data-icon="inline-start" />
                  上传剧本
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={navigationLocked}
                  onClick={() => openImport("text")}
                >
                  <ClipboardPaste data-icon="inline-start" />
                  粘贴文本
                </Button>
              </EmptyContent>
            )}
          </Empty>
        </Tabs>
      )}
      <Dialog
        open={importing}
        onOpenChange={(open) => {
          if (!open && !write.locked) closeImport();
        }}
      >
        <DialogContent
          className="max-h-[88dvh] overflow-y-auto sm:max-w-xl"
          showCloseButton={!write.locked}
        >
          <DialogHeader>
            <DialogTitle>导入剧本</DialogTitle>
            <DialogDescription>
              支持 20 MB 以内的 TXT、DOCX、MD 文件或 10 万字以内的文本。
            </DialogDescription>
          </DialogHeader>
          <form
            className={styles.surface}
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Tabs
              value={mode}
              onValueChange={(value) => {
                setMode(value);
                setRights(false);
              }}
            >
              <TabsList aria-label="剧本来源">
                <TabsTrigger disabled={write.locked} value="file">
                  上传剧本
                </TabsTrigger>
                <TabsTrigger disabled={write.locked} value="text">
                  粘贴文本
                </TabsTrigger>
              </TabsList>
              <TabsContent value="file">
                <Field data-invalid={!!fileError} data-disabled={write.locked}>
                  <FieldLabel htmlFor={id + "-file"}>上传文件</FieldLabel>
                  <Input
                    ref={fileInput}
                    aria-invalid={!!fileError}
                    aria-describedby={
                      fileError
                        ? id + "-file-error"
                        : reselectFile
                          ? id + "-reselect"
                          : undefined
                    }
                    id={id + "-file"}
                    type="file"
                    className="sr-only"
                    accept=".txt,.docx,.md"
                    disabled={write.locked}
                    onChange={(event) => {
                      setRights(false);
                      if (event.target.files?.[0])
                        setFile(event.target.files[0]);
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="h-24 border-dashed"
                    aria-describedby={
                      reselectFile ? id + "-reselect" : undefined
                    }
                    disabled={write.locked}
                    onClick={() => fileInput.current?.click()}
                  >
                    <Upload data-icon="inline-start" />
                    {file ? "更换文件" : "选择剧本文件"}
                  </Button>
                  {reselectFile && (
                    <FieldDescription id={id + "-reselect"}>
                      请重新选择本地剧本文件，确认后再上传。
                    </FieldDescription>
                  )}
                  {file && (
                    <div className="flex flex-wrap items-center gap-2">
                      {!fileError && /\.(md|txt)$/i.test(file.name) ? (
                        <ScriptPreview source={file} />
                      ) : (
                        <Typeset as="span" className="truncate">
                          {file.name}
                        </Typeset>
                      )}
                      <Typeset as="span" variant="caption">
                        {(file.size / 1024).toFixed(2)} KB
                      </Typeset>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={write.locked}
                        onClick={() => {
                          setFile(undefined);
                          setRights(false);
                          if (fileInput.current) fileInput.current.value = "";
                        }}
                      >
                        移除文件
                      </Button>
                    </div>
                  )}
                  {fileError && (
                    <FieldError id={id + "-file-error"}>{fileError}</FieldError>
                  )}
                </Field>
              </TabsContent>
              <TabsContent value="text">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={id + "-title"}>剧本名称</FieldLabel>
                    <Input
                      id={id + "-title"}
                      maxLength={100}
                      value={title}
                      disabled={write.locked}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={id + "-text"}>粘贴文本</FieldLabel>
                    {generatedText && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={write.locked || text === generatedText}
                        onClick={() =>
                          setText((value) =>
                            value.trim()
                              ? value + "\n\n" + generatedText
                              : generatedText,
                          )
                        }
                      >
                        加入生成的剧本
                      </Button>
                    )}
                    <Textarea
                      id={id + "-text"}
                      className="min-h-56"
                      value={text}
                      disabled={write.locked}
                      onChange={(event) => setText(event.target.value)}
                    />
                    <Typeset variant="caption">
                      {count.toLocaleString()} / 100,000
                    </Typeset>
                  </Field>
                </FieldGroup>
              </TabsContent>
            </Tabs>
            <Field orientation="horizontal">
              <Checkbox
                id={id + "-rights"}
                checked={rights}
                disabled={write.locked}
                onCheckedChange={(checked) => setRights(checked === true)}
              />
              <FieldLabel htmlFor={id + "-rights"}>
                我有权使用剧本，并已审核上传内容。
              </FieldLabel>
            </Field>
            {writeFeedback}
            <Button
              type="submit"
              className="self-end"
              disabled={
                write.locked ||
                !rights ||
                !!fileError ||
                (mode === "file" && !file) ||
                (!file &&
                  (!text.trim() || count > scriptLimit || text.includes("\0")))
              }
            >
              {write.pending
                ? "正在提交…"
                : mode === "file"
                  ? "上传并解析"
                  : "保存为剧本草稿"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      {active &&
        episodeReader &&
        episodeDirectory &&
        sourceDirectory &&
        createPortal(
          <ScriptEpisodeDirectory
            key={headVersion}
            {...episodeDirectory}
            current={readingEpisodes ? episodeDirectory.current : undefined}
            disabled={sourceSelectionLocked || navigationLocked}
            select={(id) => {
              setShowOriginal(false);
              onPreviewSource?.(undefined);
              episodeDirectory.select(id);
            }}
          />,
          sourceDirectory,
        )}
      {active &&
        readingEpisodes &&
        episodeReader?.((episodeId, restore) =>
          setReview({ episodeId, restore }),
        )}
      <section className={styles.surface} hidden={readingEpisodes}>
        {version && !previewSource && (
          <Typeset as="h3" variant="body" className="font-semibold">
            {onlySource?.title ?? "剧本来源"}
          </Typeset>
        )}
        {actionsTarget === undefined && scriptActions && (
          <div className="flex flex-wrap items-center gap-2">
            {scriptActions}
          </div>
        )}
        {initialExcerpt && (
          <Typeset variant="muted">
            正在查看此次制作引用的剧本版本。
            {detail.data &&
            selected === initialExcerpt.lineage_id &&
            detail.data.id !== initialExcerpt.source_id
              ? "引用的来源已不可用。"
              : null}
          </Typeset>
        )}
        {sources.error && (
          <ContentState
            state="error"
            title="无法读取剧本来源"
            actions={
              <Button
                onClick={() => {
                  void sources.mutate();
                  if (detail.error && selected) void detail.mutate();
                }}
              >
                重试
              </Button>
            }
          />
        )}
        {sources.isLoading && (
          <Typeset role="status">正在读取剧本来源…</Typeset>
        )}
        {(!version || (sources.data && !sources.data.items?.length)) && (
          <Typeset variant="muted">暂无剧本来源。</Typeset>
        )}
        {sourceRows.length > 0 &&
          sourceDirectory &&
          createPortal(
            <Collapsible asChild defaultOpen={!readingEpisodes}>
              <SidebarMenuItem>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton>
                    <FolderClosed />
                    <Typeset as="span">上传的素材</Typeset>
                    <ChevronRight className="ml-auto group-data-[state=open]/menu-button:rotate-90" />
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <CollapsibleContent asChild>
                  <SidebarMenuSub aria-label="上传的素材" className="min-w-0">
                    {sourceRows.map(({ id, title }) => (
                      <SidebarMenuSubItem key={id} className="min-w-0">
                        <SidebarMenuSubButton
                          asChild
                          isActive={!!previewSource && selected === id}
                          className="w-full min-w-0 justify-start font-normal"
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            className="w-full min-w-0 justify-start font-normal"
                            aria-pressed={!!previewSource && selected === id}
                            disabled={sourceSelectionLocked}
                            onClick={() => {
                              setSelected(id);
                              setShowOriginal(false);
                              setShowImport(false);
                              onPreviewSource?.(title);
                            }}
                          >
                            <FileText />
                            <Typeset as="span" className="truncate">
                              {title}
                            </Typeset>
                          </Button>
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    ))}
                  </SidebarMenuSub>
                </CollapsibleContent>
              </SidebarMenuItem>
            </Collapsible>,
            sourceDirectory,
          )}
        {!onlySource && (
          <div
            className={sourceDirectory ? styles.inlineSources : "grid gap-1"}
          >
            {sourceRows.map(({ id, title }) => (
              <Button
                key={id}
                className="w-full justify-start"
                variant={selected === id ? "secondary" : "ghost"}
                aria-pressed={selected === id}
                disabled={sourceSelectionLocked}
                onClick={() => setSelected(id)}
              >
                <FileText data-icon="inline-start" />
                <Typeset as="span" className="truncate">
                  {title}
                </Typeset>
              </Button>
            ))}
          </div>
        )}
        {(hasMoreSources || pageSize !== DEFAULT_PAGE_SIZE) && (
          <PageSizeSelect
            value={pageSize}
            label="剧本来源每页数量"
            onChange={(size) => {
              setSourcePage(0);
              setPageSize(size);
            }}
            disabled={sources.isLoading || write.locked || !!edit}
          />
        )}
        {sourcePage > 0 && (
          <Button
            variant="ghost"
            disabled={write.locked || !!edit}
            onClick={() => setSourcePage(0)}
          >
            返回首批来源
          </Button>
        )}
        {sources.data?.next_position !== undefined && (
          <Button
            variant="ghost"
            disabled={write.locked || !!edit}
            onClick={() => setSourcePage(sources.data!.next_position!)}
          >
            下一批来源
          </Button>
        )}
        {detail.error && !sources.error && (
          <ContentState
            state="error"
            title="无法读取此剧本正文"
            actions={
              <Button onClick={() => void detail.mutate()}>重新读取正文</Button>
            }
          />
        )}
        {detail.isLoading && <Typeset role="status">正在读取正文…</Typeset>}
        {sourceDetail && (
          <div className="grid gap-2">
            {readable && (
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setRawID(reading ? sourceDetail.id : undefined)
                  }
                >
                  {reading ? "查看原文" : "返回阅读"}
                </Button>
                <ScriptPreview source={original} />
              </div>
            )}
            {reading ? (
              !readingEpisodes && <ScriptReading text={display} />
            ) : (
              <Textarea
                ref={sourceInput}
                readOnly={!edit || !writable || assetLocked}
                disabled={write.pending}
                onChange={(event) => {
                  if (edit) setEdit({ ...edit, text: event.target.value });
                }}
                aria-label={
                  edit ? "编辑剧本正文" : "剧本正文，选中文字可只处理一场"
                }
                className={styles.manuscript}
                value={edit?.text ?? sourceDetail.plain_text ?? ""}
              />
            )}
            {!previewSource &&
              !assetLocked &&
              writable &&
              !initialExcerpt &&
              version &&
              sourceDetail.source_lineage_id === selected &&
              (edit ? (
                <>
                  <Field orientation="horizontal">
                    <Checkbox
                      id={id + "-edit-rights"}
                      checked={edit.rights}
                      disabled={write.locked}
                      onCheckedChange={(value) =>
                        setEdit({ ...edit, rights: value === true })
                      }
                    />
                    <FieldLabel htmlFor={id + "-edit-rights"}>
                      我有权使用修改后的内容。
                    </FieldLabel>
                  </Field>
                  <div className={styles.formActions}>
                    <Button
                      variant="ghost"
                      disabled={write.locked}
                      onClick={() => setEdit(undefined)}
                    >
                      取消
                    </Button>
                    <Button
                      disabled={
                        write.locked ||
                        !edit.rights ||
                        !edit.text.trim() ||
                        edit.text === edit.source.plain_text ||
                        Array.from(edit.text).length > scriptLimit
                      }
                      onClick={saveEdit}
                    >
                      保存修改
                    </Button>
                  </div>
                </>
              ) : (
                isPlainDocument(sourceDetail.document) && (
                  <Button
                    className="justify-self-start"
                    size="sm"
                    variant="ghost"
                    disabled={write.locked}
                    onClick={() =>
                      setEdit({
                        source: sourceDetail,
                        version,
                        revision,
                        text: sourceDetail.plain_text ?? "",
                        rights: false,
                      })
                    }
                  >
                    编辑正文
                  </Button>
                )
              ))}
            {excerptError && <FieldError>{excerptError}</FieldError>}
            {!previewSource &&
              writable &&
              !edit &&
              !reading &&
              onPrepareCards &&
              cardSkills.length > 0 &&
              version &&
              selected &&
              sourceDetail.source_lineage_id === selected &&
              sourceDetail.plain_text && (
                <div className="flex flex-wrap gap-2">
                  {cardSkills.map((skill) => {
                    const method = skill.builtin_name!;
                    const label = skill.name || method;
                    return (
                      <Button
                        key={method}
                        variant="outline"
                        disabled={write.locked}
                        onClick={() => {
                          const el = sourceInput.current;
                          if (!el || !isProjectID(sourceDetail?.id)) return;
                          const hasRange = el.selectionEnd > el.selectionStart;
                          const start = hasRange ? el.selectionStart : 0,
                            end = hasRange ? el.selectionEnd : el.value.length;
                          const from = Array.from(
                              el.value.slice(0, start),
                            ).length,
                            length = Array.from(
                              el.value.slice(start, end),
                            ).length;
                          if (
                            length > 8000 ||
                            !el.value.slice(start, end).trim()
                          ) {
                            setExcerptError("请选取本场 1–8000 字的剧本正文。");
                            return;
                          }
                          setExcerptError("");
                          onPrepareCards(
                            method,
                            `${label}。剧本《${sourceDetail.title || "未命名"}》，第 ${from + 1}–${from + length} 字。`,
                            {
                              version_id: version,
                              lineage_id: selected,
                              source_id: sourceDetail.id,
                              start: from,
                              end: from + length,
                            },
                            undefined,
                            label,
                          );
                        }}
                      >
                        {label}
                      </Button>
                    );
                  })}
                </div>
              )}
          </div>
        )}
        {Boolean(imports.data?.items?.length || imports.error) && (
          <Typeset as="h2" variant="body" className="font-semibold">
            文件导入记录
          </Typeset>
        )}
        {imports.error && (
          <Alert role="alert">
            <AlertDescription>无法读取文件导入记录。</AlertDescription>
          </Alert>
        )}
        {imports.data?.items?.map((job) => (
          <Item key={job.id} variant="muted" className="flex-col items-start">
            <Typeset>
              {job.status ? importStatuses[job.status] : "状态待核对"}
            </Typeset>
            {job.files?.map((entry) => (
              <Typeset key={entry.asset_id}>
                {entry.file_name ?? "剧本文件"} ·{" "}
                {entry.status === "failed"
                  ? (entry.failure_code ?? "解析失败")
                  : entry.status === "succeeded"
                    ? "已归档"
                    : "待解析"}
              </Typeset>
            ))}
            {job.can_control && writable && (
              <div className="flex flex-wrap gap-2">
                {working(job) &&
                  job.status !== "cancel_requested" &&
                  !job.reconciliation_requested && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={write.locked}
                      onClick={() => control(job, "cancel")}
                    >
                      取消导入
                    </Button>
                  )}
                {job.needs_reconciliation && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={write.locked}
                    onClick={() => control(job, "reconcile")}
                  >
                    核对结果
                  </Button>
                )}
                {job.retryable && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={write.locked}
                    onClick={() => control(job, "retry")}
                  >
                    重试解析
                  </Button>
                )}
              </div>
            )}
          </Item>
        ))}
      </section>
      {!importing && writeFeedback}
    </div>
  );
}
