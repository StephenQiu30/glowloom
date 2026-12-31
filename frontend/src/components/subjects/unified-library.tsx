"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState, type SetStateAction } from "react";
import dynamic from "next/dynamic";
import { useSpace } from "@/components/spaces/space-context";
import { toast } from "@/components/feedback/notification";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  Download,
  ListChecks,
  Star,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "cn";
import { batchSubjects, exportSubjects } from "@/api/subjects";
import { Button } from "@/components/ui/button";
import { AssetCardButton } from "@/components/assets/asset-card-parts";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import { Skeleton } from "@/components/ui/skeleton";
import { ContentState } from "@/components/layout/content-state";
import { CollectionContinuation } from "@/components/layout/collection-continuation";
import { RequestError } from "@/lib/request";
import { UnifiedSubjectMedia } from "./unified-media";
import {
  UnifiedSubjectToolbar,
  defaultSubjectFilter,
  type SubjectFilter,
} from "./unified-toolbar";
import {
  requireSubjectBatchResult,
  selectedSubjectMedia,
  subjectError,
  subjectBatchError,
  subjectRelativeTime,
  type UnifiedSubject,
  type SubjectSelection,
} from "./unified-contracts";
import "./unified-subjects.css";
import { useSubjectList } from "./use-subject-list";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { HeaderActionButton } from "@/components/layout/header-action-button";
import {
  PageActionToolbar,
  PageToolbar,
} from "@/components/layout/page-toolbar";
const Editor = dynamic(() =>
  import("./unified-editor").then((m) => m.UnifiedSubjectEditor),
);
type Mutation = {
  key: string;
  context: AbortSignal;
  body: { action: string; items: SubjectSelection[] };
  subjects: UnifiedSubject[];
};
type SubjectLibraryProps = {
  pageToolbar?: boolean;
  embedded?: boolean;
  onLockChange?: (locked: boolean) => void;
  onBatchMode?: (batch: boolean) => void;
  actorID: string;
  scopeID: string;
  query?: string;
  onSelect?: (value: UnifiedSubject) => void;
};
export function UnifiedSubjectLibrary(props: SubjectLibraryProps) {
  return (
    <SubjectLibrary
      key={JSON.stringify([props.actorID, props.scopeID])}
      {...props}
    />
  );
}
function SubjectLibrary({
  actorID,
  scopeID,
  query = "",
  onSelect,
  pageToolbar = false,
  embedded = false,
  onLockChange,
  onBatchMode,
}: SubjectLibraryProps) {
  const { selected: space } = useSpace();
  const writable = !space || (space.id === scopeID && space.writable);
  const [preview, setPreview] = useState<UnifiedSubject | null>(null);
  const [filter, setFilter] = useState<SubjectFilter>(defaultSubjectFilter);
  const {
    page,
    error,
    loading,
    restartRequired,
    loadMore,
    retry,
    refresh,
    context,
    available,
  } = useSubjectList(actorID, scopeID, query, filter);
  const [batch, setBatch] = useState(false);
  const [batchQuery, setBatchQuery] = useState(query);
  if (batchQuery !== query) {
    setBatchQuery(query);
    setBatch(false);
  }
  const [selectionState, setSelectionState] = useState<{
    query: string;
    items: UnifiedSubject[];
  }>({ query, items: [] });
  const selected =
    page && selectionState.query === query ? selectionState.items : [];
  function setSelected(value: SetStateAction<UnifiedSubject[]>) {
    setSelectionState((previous) => ({
      query,
      items:
        typeof value === "function"
          ? value(previous.query === query ? previous.items : [])
          : value,
    }));
  }
  const [editing, setEditing] = useState<UnifiedSubject | "new" | null>(null);
  const [deleting, setDeleting] = useState<UnifiedSubject[] | null>(null);
  const [pending, setPending] = useState(false);
  const [writeError, setWriteError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const operation = useRef<Mutation | null>(null);
  const busy = useRef(false);
  const flight = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);
  const exportBusy = useRef(false);
  const locked = pending || uncertain || exporting;
  const searching = Boolean(query.trim());
  useEffect(() => {
    if (!available) return;
    onLockChange?.(locked || !!editing);
    return () => onLockChange?.(false);
  }, [available, locked, editing, onLockChange]);
  useEffect(() => {
    if (!available) return;
    onBatchMode?.(batch);
    return () => onBatchMode?.(false);
  }, [available, batch, onBatchMode]);
  useEffect(() => () => flight.current?.abort(), []);
  async function mutate(action?: string, subjects?: UnifiedSubject[]) {
    if (!context.isCurrent() || busy.current || exportBusy.current) return;
    const op =
      operation.current ??
      (action && subjects?.length
        ? {
            key: crypto.randomUUID(),
            context: context.signal,
            subjects,
            body: {
              action,
              items: subjects.map((s) => ({
                id: s.id,
                expected_revision: s.revision,
              })),
            },
          }
        : null);
    if (!op || op.context.aborted) return;
    operation.current = op;
    busy.current = true;
    setPending(true);
    setWriteError("");
    const controller = new AbortController();
    flight.current = controller;
    const { signal, isCurrent } = context.withSignal(controller.signal);
    try {
      const response = requireSubjectBatchResult(
        await batchSubjects(op.body, {
          headers: { "Idempotency-Key": op.key },
          signal,
        }),
        op.body.items,
      );
      if (!isCurrent()) return;
      const failures = response.items.filter((i) => i.status !== "succeeded");
      const failedIDs = new Set(failures.map((i) => i.id));
      setSelected(op.subjects.filter((s) => failedIDs.has(s.id)));
      setWriteError(
        failures.length
          ? `${response.items.length - failures.length} 项已完成，${failures.length} 项未完成。${new Set(failures.map((item) => item.code)).size === 1 ? subjectBatchError(failures[0].code) : "请重试未完成的主体。"}`
          : "",
      );
      if (op.body.action === "delete" && !failures.length)
        toast.success(`已删除 ${response.items.length} 个主体`);
      operation.current = null;
      setUncertain(false);
      setDeleting(null);
      if (!failures.length) setBatch(false);
      refresh();
    } catch (e) {
      if (isCurrent()) {
        setWriteError(subjectError(e));
        const unknown = !(
          e instanceof RequestError &&
          e.status >= 400 &&
          e.status < 500
        );
        setUncertain(unknown);
        if (!unknown) operation.current = null;
      }
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  async function download(subjects: UnifiedSubject[]) {
    if (
      !context.isCurrent() ||
      !subjects.length ||
      locked ||
      exportBusy.current ||
      busy.current
    )
      return;
    exportBusy.current = true;
    setExporting(true);
    setWriteError("");
    const controller = new AbortController();
    flight.current = controller;
    const { signal, isCurrent } = context.withSignal(controller.signal);
    let url = "";
    try {
      const blob = await exportSubjects(
        {
          items: subjects.map((s) => ({ id: s.id, version_id: s.version_id })),
        },
        { responseType: "blob", signal },
      );
      if (!isCurrent()) return;
      if (!(blob instanceof Blob) || !blob.size)
        throw new Error("empty_export");
      url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download =
        subjects.length === 1 ? `${subjects[0].name}.zip` : "主体.zip";
      document.body.append(link);
      link.click();
      link.remove();
      setBatch(false);
      setSelected([]);
    } catch (e) {
      if (isCurrent()) setWriteError(subjectError(e));
    } finally {
      exportBusy.current = false;
      if (url) setTimeout(() => URL.revokeObjectURL(url), 0);
      if (!controller.signal.aborted) setExporting(false);
    }
  }
  function toggle(subject: UnifiedSubject) {
    if (
      !selected.some((item) => item.id === subject.id) &&
      selected.length >= 120
    ) {
      setWriteError("每次最多选择 120 个主体。");
      return;
    }
    setBatch(true);
    setSelected((items) =>
      items.some((i) => i.id === subject.id)
        ? items.filter((i) => i.id !== subject.id)
        : [...items, subject],
    );
  }
  function openDelete(subjects: UnifiedSubject[]) {
    setWriteError("");
    setDeleting(subjects);
  }
  function changeFilter(value: SubjectFilter) {
    setFilter(value);
    setSelected([]);
    setBatch(false);
  }
  const batchTrigger = useRef<HTMLButtonElement>(null);
  const cancelBatchTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (batch) cancelBatchTrigger.current?.focus();
  }, [batch]);
  const allFavorites = selected.length > 0 && selected.every((s) => s.favorite);
  function managementItems(subject: UnifiedSubject, contextMenu = false) {
    const Item = contextMenu ? ContextMenuItem : DropdownMenuItem;
    const Separator = contextMenu
      ? ContextMenuSeparator
      : DropdownMenuSeparator;
    return (
      <>
        <Item onSelect={() => setEditing(subject)}>
          <Pencil aria-hidden="true" />
          设置主体
        </Item>
        <Item onSelect={() => void download([subject])}>
          <Download aria-hidden="true" />
          下载
        </Item>
        <Item
          onSelect={() =>
            void mutate(subject.favorite ? "unfavorite" : "favorite", [subject])
          }
        >
          <Star
            aria-hidden="true"
            className={
              subject.favorite
                ? "fill-current text-[var(--favorite-foreground)]"
                : undefined
            }
          />
          {subject.favorite ? "取消收藏" : "收藏"}
        </Item>
        <Separator />
        <Item onSelect={() => openDelete([subject])}>
          <Trash2 aria-hidden="true" />
          删除
        </Item>
      </>
    );
  }
  if (!available) return null;
  const filterTools = (
    <UnifiedSubjectToolbar
      showTypes={embedded}
      batchTriggerRef={batchTrigger}
      showBatchAction={writable && !pageToolbar}
      searching={!!query.trim()}
      value={filter}
      disabled={locked}
      onChange={changeFilter}
      onBatch={() => {
        setBatch(true);
        setSelected([]);
      }}
    />
  );
  return (
    <section
      className="unified-subject-library flex min-w-0 flex-col gap-5"
      aria-label="主体"
    >
      {(!batch || (pageToolbar && !embedded)) &&
        (pageToolbar ? (
          <PageActionToolbar filters={filterTools} />
        ) : (
          filterTools
        ))}

      {writable && (
        <PageToolbar
          portal={pageToolbar && (!embedded || !batch)}
          slot={batch ? "actions" : "header-actions"}
        >
          {batch ? (
            <Toolbar
              className={cn(
                "unified-subject-toolbar flex-wrap",
                !embedded && "order-first w-full",
              )}
              data-selection-toolbar
              aria-label="主体批量操作"
              data-asset-batch={embedded || undefined}
            >
              <Typeset
                as="span"
                variant="muted"
                role="status"
                className="tabular-nums"
              >
                已选择 {selected.length} 项内容
              </Typeset>
              <Button
                size="lg"
                variant="ghost"
                disabled={locked || !selected.length}
                onClick={() => openDelete(selected)}
              >
                <Trash2 data-icon="inline-start" />
                删除
              </Button>
              <Button
                size="lg"
                variant="ghost"
                disabled={locked || !selected.length}
                onClick={() => void download(selected)}
              >
                <Download data-icon="inline-start" />
                下载
              </Button>
              <Button
                size="lg"
                variant="ghost"
                disabled={locked || !selected.length}
                onClick={() =>
                  void mutate(
                    allFavorites ? "unfavorite" : "favorite",
                    selected,
                  )
                }
              >
                <Star data-icon="inline-start" />
                {allFavorites ? "取消收藏" : "收藏"}
              </Button>
              <Button
                size="lg"
                variant="ghost"
                disabled={locked}
                ref={cancelBatchTrigger}
                onClick={() => {
                  setBatch(false);
                  setSelected([]);
                  requestAnimationFrame(() => batchTrigger.current?.focus());
                }}
              >
                <X data-icon="inline-start" />
                取消选择
              </Button>
            </Toolbar>
          ) : pageToolbar ? (
            <ToolbarGroup aria-label="主体操作">
              <HeaderActionButton
                variant="ghost"
                size="icon-sm"
                data-size="toolbar-icon"
                label="批量操作"
                icon={ListChecks}
                ref={batchTrigger}
                disabled={locked}
                onClick={() => {
                  setBatch(true);
                  setSelected([]);
                }}
              />
            </ToolbarGroup>
          ) : null}
        </PageToolbar>
      )}
      {writeError ? (
        <FeedbackToast
          message={writeError}
          action={
            uncertain && !deleting && !pending
              ? { label: "重试原操作", onClick: () => void mutate() }
              : undefined
          }
        />
      ) : null}
      {!page && loading ? (
        <div
          className="resource-card-grid unified-subject-grid"
          data-mobile-columns="1"
          aria-label="正在读取主体"
        >
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-60 w-full" />
          ))}
        </div>
      ) : !page && error ? (
        <ContentState
          state="error"
          title="暂时无法读取主体"
          description={error}
          actions={
            <Button variant="outline" onClick={retry}>
              重试读取
            </Button>
          }
        />
      ) : (
        <>
          <div
            className="resource-card-grid unified-subject-grid"
            data-mobile-columns="1"
          >
            {writable &&
            !searching &&
            !filter.favorite &&
            !batch &&
            !onSelect ? (
              <AssetCardButton
                className="unified-subject-new"
                disabled={locked}
                onClick={() => setEditing("new")}
              >
                <span
                  className="unified-subject-cover unified-subject-create"
                  data-asset-cover
                >
                  <Plus className="size-5 text-muted-foreground" />
                </span>
                <span className="resource-card-info unified-subject-info">
                  <Typeset as="span" className="resource-card-title block">
                    新建主体
                  </Typeset>
                  <span
                    className="resource-card-meta-placeholder"
                    aria-hidden="true"
                  />
                </span>
              </AssetCardButton>
            ) : null}
            {page?.items.map((subject) => (
              <ContextMenu key={subject.id}>
                <ContextMenuTrigger
                  asChild
                  disabled={!writable || batch || !!onSelect || locked}
                >
                  <article className="unified-subject-card relative min-w-0">
                    <div className="relative">
                      <Button
                        variant="ghost"
                        className="unified-subject-open h-auto w-full p-0"
                        disabled={locked}
                        onClick={() => {
                          if (!context.isCurrent()) return;
                          if (!writable) setPreview(subject);
                          else if (batch) toggle(subject);
                          else if (onSelect) onSelect(subject);
                          else setEditing(subject);
                        }}
                        aria-label={`${!writable ? "预览" : batch ? "选择" : onSelect ? "引用" : "设置"}主体 ${subject.name}`}
                      >
                        <span className="unified-subject-cover">
                          <UnifiedSubjectMedia
                            scopeID={scopeID}
                            media={selectedSubjectMedia(
                              subject,
                              subject.primary,
                            )}
                            label={subject.name}
                          />
                        </span>
                      </Button>
                      {writable && !onSelect ? (
                        <Checkbox
                          className="unified-subject-action unified-subject-select"
                          data-persistent={batch || undefined}
                          aria-label={`选择主体 ${subject.name}`}
                          checked={selected.some((s) => s.id === subject.id)}
                          disabled={locked}
                          onCheckedChange={() => toggle(subject)}
                        />
                      ) : null}
                      {writable && !(batch && onSelect) ? (
                        <Button
                          variant="secondary"
                          size="icon"
                          data-size="toolbar-icon"
                          className="unified-subject-action unified-subject-favorite"
                          data-persistent={subject.favorite || undefined}
                          aria-label={`${subject.favorite ? "取消收藏" : "收藏"} ${subject.name}`}
                          aria-pressed={subject.favorite}
                          disabled={locked}
                          onClick={() =>
                            void mutate(
                              subject.favorite ? "unfavorite" : "favorite",
                              [subject],
                            )
                          }
                        >
                          <Star
                            className={
                              subject.favorite ? "fill-current" : undefined
                            }
                          />
                        </Button>
                      ) : null}
                    </div>
                    <div
                      className="resource-card-info unified-subject-info"
                      data-card-actions={
                        (writable && !batch && !onSelect) || undefined
                      }
                    >
                      <Typeset
                        className="resource-card-title truncate"
                        title={subject.name}
                      >
                        {subject.name}
                      </Typeset>
                      <Typeset
                        className="resource-card-caption truncate text-muted-foreground"
                        suppressHydrationWarning
                      >
                        主体 ·{" "}
                        {subjectRelativeTime(
                          query.trim() || filter.order.startsWith("created")
                            ? subject.created_at
                            : subject.updated_at,
                          query.trim() || filter.order.startsWith("created")
                            ? "created"
                            : "updated",
                        )}
                      </Typeset>
                    </div>
                    {writable && !batch && !onSelect ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="secondary"
                            size="icon"
                            data-size="toolbar-icon"
                            className="unified-subject-action unified-subject-more"
                            aria-label={`更多 ${subject.name}`}
                            disabled={locked}
                          >
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          className="unified-subject-menu"
                        >
                          {managementItems(subject)}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </article>
                </ContextMenuTrigger>
                {writable && !batch && !onSelect && !locked ? (
                  <ContextMenuContent className="unified-subject-menu">
                    {managementItems(subject, true)}
                  </ContextMenuContent>
                ) : null}
              </ContextMenu>
            ))}
          </div>
          {!page?.items.length &&
          (!writable || searching || filter.favorite) ? (
            <ContentState
              className="unified-subject-empty"
              title={
                filter.favorite
                  ? "当前已开启筛选，部分内容可能被隐藏"
                  : "暂无相关资产"
              }
            />
          ) : null}
          <CollectionContinuation
            cursor={page?.next_cursor}
            loading={loading}
            disabled={locked}
            error={error}
            onContinue={loadMore}
            onRetry={retry}
            onRestart={restartRequired ? refresh : undefined}
          />
        </>
      )}
      {preview && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreview(null);
          }}
        >
          <DialogContent className="max-h-[85dvh] overflow-y-auto">
            <DialogTitle>{preview.name}</DialogTitle>
            <DialogDescription className="break-words whitespace-pre-wrap">
              {preview.description || "主体预览"}
            </DialogDescription>
            {[
              preview.primary,
              ...preview.references,
              ...(preview.voice ? [preview.voice.media] : []),
            ].map((media) => (
              <div
                key={media.binding_id}
                className={cn(
                  "relative",
                  media.kind !== "audio" && "aspect-video",
                )}
              >
                <UnifiedSubjectMedia
                  scopeID={scopeID}
                  media={selectedSubjectMedia(preview, media)}
                  label={media.file_name}
                  interactive
                />
              </div>
            ))}
          </DialogContent>
        </Dialog>
      )}
      {writable && editing ? (
        <Editor
          actorID={actorID}
          scopeID={scopeID}
          initial={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      ) : null}
      {writable && deleting ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !locked) setDeleting(null);
          }}
        >
          <DialogContent
            role="alertdialog"
            className="unified-subject-source"
            showCloseButton={!locked}
          >
            <DialogTitle>确认删除主体</DialogTitle>
            <DialogDescription>
              删除后无法恢复，关联的历史作品将无法重新编辑。
            </DialogDescription>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => setDeleting(null)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={pending || exporting}
                onClick={() => void mutate("delete", deleting)}
              >
                {pending ? "正在删除…" : uncertain ? "重试原删除" : "删除"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
