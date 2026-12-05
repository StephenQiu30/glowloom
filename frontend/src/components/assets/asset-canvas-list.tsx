"use client";

import {
  DEFAULT_PAGE_SIZE,
  appendPageItems,
  nextPageCursor,
} from "@/lib/pagination";
import { useEffect, useRef, useState } from "react";
import { ListChecks } from "lucide-react";
import { useBatchToolbarFocus } from "./use-batch-toolbar-focus";
import { Toolbar } from "@/components/ui/toolbar";
import { HeaderActionButton } from "@/components/layout/header-action-button";
import { PageToolbar } from "@/components/layout/page-toolbar";
import Link from "next/link";
import dynamic from "next/dynamic";
import { getProject } from "@/api/projects";
import { requireProject, type Project } from "@/components/projects/project";
import {
  Copy,
  MoreHorizontal,
  Pencil,
  Plus,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { applyCanvasAssetCommand, listAssetCanvases } from "@/api/canvases";
import { publishProjectInvalidation } from "@/components/projects/project-presentation-store";
import { CanvasDeleteConfirmation } from "@/components/projects/canvas-delete-confirmation";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { useSpace } from "@/components/spaces/space-context";
import { ContentState } from "@/components/layout/content-state";
import { CollectionContinuation } from "@/components/layout/collection-continuation";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import {
  defaultAssetFilters,
  assetDateRange,
  hasAssetFilters,
  requireAssetCanvases,
  type AssetFilters,
  type AssetCanvasItem,
} from "./asset-collection";
import { AssetCreateProject } from "@/components/projects/asset-create-project";
import { ProjectCreationStatus } from "@/components/projects/project-creation";
import { AssetTemplateList, type AssetTemplate } from "./asset-template-list";
import {
  AssetCardCover,
  AssetCardTitle,
  AssetCardMeta,
} from "./asset-card-parts";
import { formatAssetTime } from "./asset-time";
import { assetActionFeedback } from "./asset-action-feedback";

const ProjectCopyDialog = dynamic(() =>
  import("@/components/projects/project-copy-dialog").then(
    (module) => module.ProjectCopyDialog,
  ),
);

type Intent = {
  key: string;
  body: Parameters<typeof applyCanvasAssetCommand>[0];
  items: AssetCanvasItem[];
};
export function AssetCanvasList({
  kind,
  collection,
  filters = defaultAssetFilters,
  onClear,
  onLock,
  onBatchMode,
  toolbarInHeader = false,
  recent = false,
}: {
  kind: "canvas" | "short_drama";
  collection: "current" | "legacy";
  onLock: (locked: boolean) => void;
  toolbarInHeader?: boolean;
} & (
  | { recent: true; filters?: never; onClear?: never; onBatchMode?: never }
  | {
      recent?: false;
      filters: AssetFilters;
      onClear: () => void;
      onBatchMode: (batch: boolean) => void;
    }
)) {
  const [page, setPage] = useState<ReturnType<
    typeof requireAssetCanvases
  > | null>(null);
  const [cursor, setCursor] = useState<string>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [errorStatus, setErrorStatus] = useState(0);
  const [retry, setRetry] = useState(0);
  const loadedCursors = useRef(new Set<string>());
  const [creating, setCreating] = useState(false);
  const [template, setTemplate] = useState<AssetTemplate | undefined>();
  const [batch, setBatch] = useState(false);
  const batchToolbar = useBatchToolbarFocus(batch);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<AssetCanvasItem[] | null>(null);
  const [renaming, setRenaming] = useState<AssetCanvasItem | null>(null);
  const [copySource, setCopySource] = useState<Project | null>(null);
  const editName = useRef<HTMLInputElement>(null);
  const openingDialog = useRef(false);
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  function rememberDialogTrigger(event: { currentTarget: HTMLButtonElement }) {
    dialogTrigger.current = event.currentTarget;
  }
  function restoreDialogFocus(event: Event) {
    if (dialogTrigger.current?.isConnected) {
      event.preventDefault();
      dialogTrigger.current.focus();
    }
  }

  const [name, setName] = useState("");
  const [intent, setIntent] = useState<Intent | null>(null);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeTone, setNoticeTone] = useState<"error" | "info" | "success">(
    "error",
  );
  const space = useSpace();
  const busy = useRef(false);
  const flight = useRef<AbortController | null>(null);
  const locked = writing || !!intent;
  const tailError = !!(error && page && cursor);
  const writable = !space.pending && !!space.selected?.writable;
  useEffect(
    () => () => {
      flight.current?.abort();
      onLock(false);
      onBatchMode?.(false);
    },
    [onLock, onBatchMode],
  );
  useEffect(() => {
    const controller = new AbortController();
    const loaded = loadedCursors.current;
    if (!cursor) loaded.clear();
    listAssetCanvases(
      {
        kind,
        collection,
        favorite_only: filters.favorite || undefined,
        search: filters.search || undefined,
        ...assetDateRange(filters.from, filters.through),
        sort: filters.sort,
        order: filters.order,
        limit: recent ? 5 : DEFAULT_PAGE_SIZE,
        cursor,
      },
      { signal: controller.signal },
    )
      .then((value) => requireAssetCanvases(value, kind, collection))
      .then((result) => {
        if (controller.signal.aborted) return;
        if (cursor) loaded.add(cursor);
        const nextCursor = nextPageCursor(
          result.next_cursor,
          result.items.length,
          loaded,
        );
        setPage((previous) => {
          if (!cursor || !previous)
            return { ...result, next_cursor: nextCursor };
          return {
            items: appendPageItems(previous.items, result.items),
            next_cursor: nextCursor,
          };
        });
        setError("");
        setErrorStatus(0);
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        const status = reason instanceof RequestError ? reason.status : 0;
        setErrorStatus(status);
        if (status === 401 || status === 403) {
          setPage(null);
          setSelected([]);
        }
        setError(readErrorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [kind, collection, filters, cursor, retry, recent]);
  function readPage(next?: string) {
    setPending(true);
    setError("");
    setCursor(next);
    setRetry((value) => value + 1);
  }
  const selectionLimit = kind === "short_drama" ? 100 : 50;
  const chosen = page?.items.filter((item) => selected.includes(item.id)) ?? [];
  function toggle(id: string) {
    if (!selected.includes(id) && selected.length >= selectionLimit) {
      setNoticeTone("info");
      setNotice(`最多选择${selectionLimit}项内容。`);
      return;
    }
    setSelected((previous) =>
      previous.includes(id)
        ? previous.filter((key) => key !== id)
        : [...previous, id],
    );
  }
  async function openProjectCopy(item: AssetCanvasItem) {
    if (busy.current) return;
    const controller = new AbortController();
    flight.current = controller;
    busy.current = true;
    setWriting(true);
    onLock(true);
    try {
      const project = requireProject(
        await getProject(
          { pid: item.project_id },
          { signal: controller.signal },
        ),
      );
      if (project.id !== item.project_id)
        throw new RequestError("invalid_receipt");
      if (!controller.signal.aborted) setCopySource(project);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setNoticeTone("error");
        setNotice(readErrorMessage(reason));
      }
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) {
        setWriting(false);
        onLock(false);
      }
    }
  }
  async function command(
    action: "favorite" | "rename" | "delete",
    items: AssetCanvasItem[],
    favorite?: boolean,
  ) {
    if (busy.current || (!intent && (!items.length || items.length > 100)))
      return;
    const op: Intent = intent ?? {
      key: crypto.randomUUID(),
      items,
      body: {
        action,
        favorite,
        name: action === "rename" ? name.trim() : undefined,
        items: items.map((item) => ({
          id: item.id,
          expected_revision: item.revision,
          expected_favorite_revision: item.favorite_revision,
          expected_project_revision: item.is_main
            ? item.project_revision
            : undefined,
        })),
      },
    };
    busy.current = true;
    setWriting(true);
    setIntent(op);
    setNotice("");
    setNoticeTone("error");
    onLock(true);
    const controller = new AbortController();
    flight.current = controller;
    try {
      const response = await applyCanvasAssetCommand(op.body, {
        signal: controller.signal,
        headers: { "Idempotency-Key": op.key },
      });
      if (
        !Array.isArray(response.results) ||
        response.results.length !== op.items.length ||
        !Number.isSafeInteger(response.succeeded) ||
        !Number.isSafeInteger(response.failed) ||
        response.succeeded! + response.failed! !== op.items.length
      )
        throw new RequestError("invalid_receipt");
      const expected = new Set(op.items.map((item) => item.id));
      for (const item of response.results) {
        if (
          !expected.delete(item.id ?? "") ||
          !["succeeded", "failed"].includes(item.status ?? "") ||
          typeof item.code !== "string"
        )
          throw new RequestError("invalid_receipt");
      }
      if (
        response.results.filter((item) => item.status === "succeeded")
          .length !== response.succeeded
      )
        throw new RequestError("invalid_receipt");
      if (controller.signal.aborted) return;
      const outcomes = response.results.map((item) => ({
        id: item.id!,
        ok: item.status === "succeeded",
        code: item.code!,
      }));
      if (op.body.action === "rename" || op.body.action === "delete") {
        const changedProjects = new Set(
          op.items
            .filter(
              (item) =>
                item.is_main &&
                outcomes.some((result) => result.id === item.id && result.ok),
            )
            .map((item) => item.project_id),
        );
        for (const id of changedProjects) publishProjectInvalidation(id);
      }
      const label =
        op.body.action === "delete"
          ? "删除"
          : op.body.action === "rename"
            ? "重命名"
            : op.body.favorite
              ? "收藏"
              : "取消收藏";
      const failures = outcomes.filter((item) => !item.ok);
      setNoticeTone(failures.length ? "error" : "success");
      if (failures.length) {
        const summary = response.succeeded
          ? `已${label}${response.succeeded}项，${failures.length}项${label}失败。`
          : `${label}失败。`;
        const reason =
          new Set(failures.map((item) => item.code)).size === 1
            ? assetActionFeedback(failures[0].code)
            : "请重试未完成的内容。";
        setNotice(summary + reason);
      } else setNotice(`${label}成功`);
      setSelected((previous) =>
        previous.filter(
          (id) => !outcomes.some((item) => item.id === id && item.ok),
        ),
      );
      setIntent(null);
      setDeleting(null);
      setRenaming(null);
      onLock(false);
      readPage();
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (
        reason instanceof RequestError &&
        reason.status >= 400 &&
        reason.status < 500 &&
        reason.code !== "invalid_receipt"
      ) {
        setIntent(null);
        onLock(false);
        setNotice(readErrorMessage(reason));
      } else setNotice("操作结果尚未确认，请重试原操作。");
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setWriting(false);
    }
  }
  const toolbar = (
    <Toolbar
      data-asset-batch
      data-selection-toolbar
      className="flex-wrap"
      aria-label="画布操作"
    >
      <span
        role="status"
        className="text-sm text-muted-foreground tabular-nums"
      >
        已选择{chosen.length}项内容
      </span>
      <Button
        size="sm"
        data-size="toolbar"
        onPointerDown={rememberDialogTrigger}
        onFocus={rememberDialogTrigger}
        variant="ghost"
        disabled={locked || !writable || !chosen.length || chosen.length > 100}
        onClick={() => {
          setNotice("");
          setDeleting(chosen);
        }}
      >
        <Trash2 data-icon="inline-start" />
        删除
      </Button>
      <Button
        size="sm"
        data-size="toolbar"
        variant="ghost"
        disabled={locked || !chosen.length || chosen.length > 100}
        onClick={() =>
          void command(
            "favorite",
            chosen,
            !chosen.every((item) => item.favorite),
          )
        }
      >
        <Star data-icon="inline-start" />
        {chosen.length && chosen.every((item) => item.favorite)
          ? "取消收藏"
          : "收藏"}
      </Button>
      <Button
        size="sm"
        data-size="toolbar"
        ref={batchToolbar}
        variant="ghost"
        disabled={locked}
        onClick={() => {
          setBatch(false);
          onBatchMode?.(false);
          setSelected([]);
        }}
      >
        <X data-icon="inline-start" />
        取消选择
      </Button>
    </Toolbar>
  );
  const batchAction = (
    <HeaderActionButton
      ref={batchToolbar}
      label="批量操作"
      icon={ListChecks}
      disabled={locked || pending || !page || !!error}
      onClick={() => {
        setBatch(true);
        onBatchMode?.(true);
      }}
    />
  );
  return (
    <div className="grid min-w-0 gap-5">
      {!recent && kind === "canvas" && <ProjectCreationStatus />}
      {!recent && (
        <PageToolbar inHeader={toolbarInHeader && !batch} slot="actions">
          {batch ? (
            toolbar
          ) : (
            <Toolbar aria-label="画布操作">{batchAction}</Toolbar>
          )}
        </PageToolbar>
      )}
      {intent && !deleting && !renaming && (
        <Button
          className="justify-self-start"
          disabled={writing}
          onClick={() =>
            void command(
              intent.body.action!,
              intent.items,
              intent.body.favorite,
            )
          }
        >
          重试原操作
        </Button>
      )}
      {chosen.length > 100 && (
        <p className="text-sm text-muted-foreground">
          本产品每次最多操作100项，请减少选择。
        </p>
      )}
      {error && !tailError && (
        <ContentState
          state="error"
          title={
            errorStatus === 403
              ? "无权查看此空间的画布"
              : errorStatus === 401
                ? "请重新登录查看画布"
                : kind === "short_drama"
                  ? "暂时无法读取短剧"
                  : "暂时无法读取画布"
          }
          description={error}
          actions={
            <Button disabled={pending || locked} onClick={() => readPage()}>
              重试读取
            </Button>
          }
        />
      )}
      {!pending &&
        !error &&
        !page?.items.length &&
        collection === "legacy" &&
        !hasAssetFilters(filters) && <ContentState title="暂无历史画布" />}
      {pending && !page && (
        <ContentState
          state="loading"
          loadingLayout="grid"
          title="正在读取画布"
        />
      )}
      {recent &&
        kind === "canvas" &&
        !pending &&
        !error &&
        page?.items.length === 0 && (
          <ContentState icon={null} title="暂无最近画布" />
        )}
      {recent &&
        kind === "short_drama" &&
        !pending &&
        !error &&
        page?.items.length === 0 && (
          <ContentState
            icon={null}
            className="studio-projects-empty"
            title="暂无短剧"
            actions={
              <Button
                disabled={locked || !writable}
                onClick={() => {
                  setTemplate(undefined);
                  setCreating(true);
                }}
              >
                短剧画布
              </Button>
            }
          />
        )}
      {!pending &&
        !error &&
        !page?.items.length &&
        hasAssetFilters(filters) && (
          <ContentState
            title="当前已开启筛选，部分内容可能被隐藏"
            actions={
              <Button variant="ghost" onClick={onClear}>
                清除全部条件
              </Button>
            }
          />
        )}
      <div className="resource-card-grid">
        {!recent &&
          !!page &&
          (!error || tailError) &&
          !hasAssetFilters(filters) && (
            <Button
              variant="ghost"
              data-variant="asset-card"
              size="default"
              data-size="asset-card"
              aria-label={kind === "short_drama" ? "新建短剧画布" : "新建项目"}
              disabled={locked || !writable || pending}
              onClick={() => {
                setTemplate(undefined);
                setCreating(true);
              }}
            >
              <AssetCardCover variant="create">
                <Plus aria-hidden="true" />
              </AssetCardCover>
              <AssetCardTitle>
                {kind === "short_drama" ? "新建短剧画布" : "新建项目"}
              </AssetCardTitle>
            </Button>
          )}
        {page?.items.map((item) => (
          <article
            key={item.id}
            className="group relative min-w-0 [contain-intrinsic-size:auto_16rem] [content-visibility:auto]"
            aria-label={item.name}
          >
            <Button
              variant="ghost"
              data-variant="asset-card"
              size="default"
              data-size="asset-card"
              asChild={!batch && !locked}
              disabled={locked}
              aria-pressed={batch ? selected.includes(item.id) : undefined}
              onClick={batch ? () => toggle(item.id) : undefined}
            >
              {batch || locked ? (
                <span className="contents">
                  <CanvasCover item={item} />
                  <CanvasText
                    item={item}
                    sort={filters.sort}
                    reserveAction={!batch}
                  />
                </span>
              ) : (
                <Link
                  href={
                    kind === "short_drama" && item.is_main
                      ? `/short-drama/${item.project_id}`
                      : `/canvas?project_id=${item.project_id}&canvas_id=${item.id}`
                  }
                >
                  <CanvasCover item={item} />
                  <CanvasText item={item} sort={filters.sort} reserveAction />
                </Link>
              )}
            </Button>
            {batch ? (
              <Checkbox
                className="absolute top-3 left-3 after:-inset-3.5"
                checked={selected.includes(item.id)}
                disabled={locked}
                aria-label={`选择${item.name}`}
                onCheckedChange={() => toggle(item.id)}
              />
            ) : (
              <div className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 motion-reduce:transition-none max-md:opacity-100 pointer-coarse:opacity-100">
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute top-2 right-2 max-md:size-11"
                  disabled={locked}
                  aria-pressed={item.favorite}
                  aria-label={`${item.favorite ? "取消收藏" : "收藏"}${item.name}`}
                  onClick={() =>
                    void command("favorite", [item], !item.favorite)
                  }
                >
                  <Star
                    aria-hidden="true"
                    className={item.favorite ? "fill-current" : undefined}
                  />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="absolute right-1 bottom-1 max-md:size-11"
                      disabled={locked}
                      onPointerDown={rememberDialogTrigger}
                      onFocus={rememberDialogTrigger}
                      aria-label={`更多 · ${item.name}`}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    collisionPadding={8}
                    className="canvas-card-menu"
                    onCloseAutoFocus={(event) => {
                      if (openingDialog.current) {
                        event.preventDefault();
                        openingDialog.current = false;
                      }
                    }}
                  >
                    <DropdownMenuGroup>
                      <DropdownMenuItem
                        disabled={!writable}
                        onSelect={() => {
                          openingDialog.current = true;
                          setRenaming(item);
                          setName(item.name);
                        }}
                      >
                        <Pencil size={16} aria-hidden="true" />
                        重命名
                      </DropdownMenuItem>
                      {recent && item.can_copy_project ? (
                        <DropdownMenuItem
                          disabled={!writable}
                          onSelect={() => void openProjectCopy(item)}
                        >
                          <Copy aria-hidden="true" />
                          复制项目
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          onSelect={() =>
                            void command("favorite", [item], !item.favorite)
                          }
                        >
                          <Star size={16} aria-hidden="true" />
                          {item.favorite ? "取消收藏" : "收藏"}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={!writable}
                        onSelect={() => {
                          setNotice("");
                          openingDialog.current = true;
                          setDeleting([item]);
                        }}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                        删除
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </article>
        ))}
        {collection === "current" &&
          (!recent || (kind === "short_drama" && !page?.items.length)) &&
          !batch &&
          !!page &&
          (!error || tailError) &&
          !hasAssetFilters(filters) && (
            <AssetTemplateList
              kind={kind}
              limit={recent ? 2 : undefined}
              disabled={locked || !writable || pending}
              onUse={(value) => {
                setTemplate(value);
                setCreating(true);
              }}
            />
          )}
      </div>
      {!recent && (
        <CollectionContinuation
          cursor={page?.next_cursor}
          loading={pending}
          disabled={locked}
          error={tailError ? error : undefined}
          onContinue={() => readPage(page?.next_cursor ?? undefined)}
          onRetry={() => readPage(cursor)}
          onRestart={
            tailError && (errorStatus === 400 || errorStatus === 422)
              ? () => readPage()
              : undefined
          }
        />
      )}
      {creating && (
        <AssetCreateProject
          kind={kind}
          template={template}
          onClose={() => setCreating(false)}
          onLock={onLock}
        />
      )}
      {deleting && (
        <CanvasDeleteConfirmation
          description={
            deleting.some((item) => item.is_main)
              ? "所属项目也会删除。"
              : undefined
          }
          locked={locked}
          pending={writing}
          retry={!!intent}
          notice={notice}
          onClose={() => setDeleting(null)}
          onConfirm={() => void command("delete", deleting)}
          onCloseAutoFocus={restoreDialogFocus}
        />
      )}
      {copySource && (
        <ProjectCopyDialog
          project={copySource}
          onCloseAutoFocus={restoreDialogFocus}
          onClose={() => {
            setCopySource(null);
            readPage();
          }}
        />
      )}
      {renaming && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !locked) setRenaming(null);
          }}
        >
          <DialogContent
            className="gap-3 rounded-2xl p-6 sm:max-w-[28.5rem] sm:p-8"
            showCloseButton={!locked}
            onCloseAutoFocus={restoreDialogFocus}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              editName.current?.select();
            }}
          >
            <DialogTitle>
              重命名{kind === "short_drama" ? "短剧" : "画布"}
            </DialogTitle>
            <DialogDescription
              className={renaming.is_main ? undefined : "sr-only"}
            >
              {renaming.is_main
                ? "主画布名称将同时更新所属项目名称。"
                : "更新画布名称。"}
            </DialogDescription>
            <form
              className="grid gap-5"
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim() && (intent || name.trim() !== renaming.name))
                  void command("rename", [renaming]);
              }}
            >
              <Field>
                <FieldLabel className="sr-only" htmlFor="asset-rename-name">
                  名称
                </FieldLabel>
                <div className="relative">
                  <Input
                    ref={editName}
                    className="h-9 pr-16"
                    id="asset-rename-name"
                    name="name"
                    autoComplete="off"
                    maxLength={50}
                    value={name}
                    disabled={locked}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground tabular-nums"
                  >
                    {name.length} / 50
                  </span>
                </div>
              </Field>
              <DialogFooter
                separated
                className="m-0 flex-row justify-end gap-2 border-0 bg-transparent p-0"
              >
                <Button
                  type="button"
                  variant="ghost"
                  disabled={locked}
                  onClick={() => setRenaming(null)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  disabled={
                    writing ||
                    !name.trim() ||
                    (!intent && name.trim() === renaming.name)
                  }
                >
                  {writing ? "正在保存…" : intent ? "重试原操作" : "保存"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {notice && !deleting && (
        <FeedbackToast message={notice} tone={noticeTone} />
      )}
    </div>
  );
}
function CanvasCover({ item }: { item: AssetCanvasItem }) {
  return (
    <AssetCardCover>
      {item.cover_asset_id && !item.cover_unavailable ? (
        <ProjectMediaPreview
          projectID={item.project_id}
          id={item.cover_asset_id}
          kind="image"
          compact
          fit="contain"
          interactive={false}
        />
      ) : undefined}
    </AssetCardCover>
  );
}
function CanvasText({
  item,
  sort,
  reserveAction,
}: {
  item: AssetCanvasItem;
  sort: AssetFilters["sort"];
  reserveAction: boolean;
}) {
  const time = sort === "created" ? item.created_at : item.updated_at;
  return (
    <>
      <AssetCardTitle reserveAction={reserveAction}>{item.name}</AssetCardTitle>
      <AssetCardMeta
        reserveAction={reserveAction}
        title={new Date(time).toLocaleString("zh-CN")}
      >
        {item.collection === "legacy" ? "画布 · " : ""}
        {formatAssetTime(time)}
        {sort === "created" ? "创建" : "修改"}
      </AssetCardMeta>
    </>
  );
}
