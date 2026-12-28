"use client";

import { PageToolbar } from "@/components/layout/page-toolbar";
import { ProductInlineSearch } from "@/components/layout/product-inline-search";
import {
  DEFAULT_PAGE_SIZE,
  appendPageItems,
  nextPageCursor,
} from "@/lib/pagination";
import { toast } from "@/components/feedback/notification";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogContent,
} from "@/components/ui/alert-dialog";

import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  Field,
  FieldLabel,
  FieldDescription,
  FieldGroup,
} from "@/components/ui/field";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { CollectionContinuation } from "@/components/layout/collection-continuation";
import { cn } from "cn";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  ArrowLeft,
  Trash2,
  Heart,
  Folder,
  RotateCw,
  X,
  Download,
} from "lucide-react";
import { PageLayout } from "@/components/layout/page-layout";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { useSpace } from "@/components/spaces/space-context";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { ensureIndependentCreation } from "@/api/projects";
import { requireProject } from "@/components/projects/project";
import { useOptionalSession } from "@/components/auth/session";
import { RequestError } from "@/lib/request";
import { Button } from "@/components/ui/button";
import {
  CanvasAssetSearch,
  type CanvasAssetLayout,
} from "@/components/canvas-editor/controls/canvas-asset-toolbar";
import { CanvasToolbarButton } from "@/components/canvas-editor/controls/canvas-toolbar-primitives";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { ListPagination } from "@/components/layout/list-pagination";
import { Input } from "@/components/ui/input";
import {
  CardContent,
  CardHeader,
  CardAction,
  CardTitle,
  CardDescription,
  Card,
} from "@/components/ui/card";

import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import {
  listMediaLibrary,
  applyMediaLibraryCommand,
  downloadLibraryMediaAsset,
  getMediaLibraryItem,
} from "@/api/media";
import {
  requireLibraryPage,
  requireLibraryReceipt,
  mediaError,
  type LibraryPage,
  type LibraryItem,
} from "@/components/media/library";
import { DownloadButton } from "@/components/media/download-button";
import { AssetPreview } from "@/components/media/asset-preview";
import { PersonalLibraryPicker } from "./personal-reference-picker";
import { usePersonalReferenceScope } from "./reference-scope";
import {
  createPersonalReferenceCopy,
  executePersonalReferenceCopy,
  type PersonalReferenceCopy,
} from "./copy-personal-references";
import { UploadDialog } from "@/components/media/upload-dialog";
import {
  LibraryToolbar,
  mediaKinds as kinds,
  type LibraryFilter as Filter,
} from "./library-toolbar";
function Library({
  projectID,
  writable,
  filter,
  onFilter,
  onLock,
  onBack,
  panel,
  refreshKey,
}: {
  projectID?: string;
  writable: boolean;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  onLock: (locked: boolean) => void;
  onBack?: false | (() => void);
  panel?: ComponentProps<typeof LibraryToolbar>["panel"];
  refreshKey?: number;
}) {
  const session = useOptionalSession();
  const scope: API.LibraryScope = projectID
    ? { kind: "project", project_id: projectID }
    : { kind: "personal" };
  const sourceLabel = projectID ? "团队素材" : "个人素材";
  const login = useLoginDialog();
  const { selected: team } = useSpace();
  const personalScope = usePersonalReferenceScope();
  const [importing, setImporting] = useState(false);
  const copy = useRef<PersonalReferenceCopy | null>(null);
  const copyRequest = useRef<AbortController | null>(null);
  useEffect(() => () => copyRequest.current?.abort(), []);
  const [upload, setUpload] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [page, setPage] = useState<LibraryPage | null>(null);
  const [pageIndex, setPageIndex] = useState(1);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [errorStatus, setErrorStatus] = useState(0);
  const loadedCursors = useRef(new Set<string>());
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [batch, setBatch] = useState(false);
  const [detail, setDetail] = useState<LibraryItem | null>(null);
  const [folderName, setFolderName] = useState("");
  const [folderOpen, setFolderOpen] = useState(false);
  const [confirm, setConfirm] = useState<
    "recycle_items" | "restore_items" | null
  >(null);
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState("");
  const [pendingOperation, setPendingOperation] = useState<{
    body: API.LibraryCommand;
    key: string;
    base: LibraryPage;
  } | null>(null);
  const busy = useRef(false);
  const previewOpener = useRef<HTMLButtonElement | null>(null);
  const libraryElement = useRef<HTMLElement | null>(null);
  const uploadPlacement = useRef<{
    body: API.LibraryCommand;
    key: string;
    base: LibraryPage;
  } | null>(null);
  const actorID = session?.actor.id;
  const usesCursor = !panel;
  const appendError = !!(usesCursor && cursor && page && error);
  const showPageContent = (!loading && !error) || (usesCursor && !!cursor);
  useEffect(() => () => onLock(false), [onLock]);
  useEffect(() => {
    if (!actorID) return;
    const controller = new AbortController();
    const loaded = loadedCursors.current;
    if (!cursor) loaded.clear();
    let adjustingPage = false;
    listMediaLibrary(
      {
        scope: projectID ? "project" : "personal",
        project_id: projectID,
        kind: filter.kind,
        search: filter.search,
        favorite_only: !projectID && filter.favorite,
        recent_only: filter.recent,
        catalog_state: filter.trash ? "trashed" : "active",
        folder_id: filter.folder || undefined,
        order: filter.order,
        ...(usesCursor
          ? { cursor, limit: DEFAULT_PAGE_SIZE }
          : { page: pageIndex, page_size: DEFAULT_PAGE_SIZE }),
      },
      { signal: controller.signal },
    )
      .then((v) =>
        requireLibraryPage(
          v,
          actorID,
          usesCursor ? DEFAULT_PAGE_SIZE : undefined,
          projectID,
        ),
      )
      .then((result) => {
        if (!controller.signal.aborted) {
          if (!usesCursor) {
            const lastPage = Math.max(
              1,
              Math.ceil(result.total / DEFAULT_PAGE_SIZE),
            );
            if (pageIndex > lastPage) {
              adjustingPage = true;
              setPageIndex(lastPage);
              setSelected([]);
              return;
            }
            setPage(result);
          } else {
            if (cursor) loaded.add(cursor);
            const next = nextPageCursor(
              result.next_cursor,
              result.items.length,
              loaded,
            );
            setPage((previous) => {
              if (!cursor || !previous) return { ...result, next_cursor: next };
              return {
                ...result,
                items: appendPageItems(previous.items, result.items),
                next_cursor: next,
              };
            });
          }
          setError("");
          setErrorStatus(0);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          const status = e instanceof RequestError ? e.status : 0;
          setErrorStatus(status);
          if (!usesCursor || !cursor || status === 401 || status === 403) {
            setPage(null);
            setSelected([]);
          }
          if (status === 401) setAuthRequired(true);
          else setError(readErrorMessage(e));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && !adjustingPage) setLoading(false);
      });
    return () => controller.abort();
  }, [
    filter,
    actorID,
    pageIndex,
    retry,
    refreshKey,
    usesCursor,
    cursor,
    projectID,
  ]);
  function readMore(next: string | undefined) {
    setLoading(true);
    setError("");
    setCursor(next);
    setRetry((n) => n + 1);
  }
  function reload() {
    setLoading(true);
    setError("");
    setSelected([]);
    setDetail(null);
    setCursor(undefined);
    setRetry((n) => n + 1);
  }
  async function command(body?: API.LibraryCommand) {
    if (!writable || !page || busy.current) return;
    const op =
      pendingOperation ??
      (body ? { body, key: crypto.randomUUID(), base: page } : null);
    if (!op) return;
    busy.current = true;
    onLock(true);
    setPendingOperation(op);
    setSaving(true);
    setWriteError("");
    try {
      const receipt = requireLibraryReceipt(
        await applyMediaLibraryCommand(op.body, {
          headers: { "Idempotency-Key": op.key },
        }),
        op.base,
      );
      setPendingOperation(null);
      onLock(false);
      setConfirm(null);
      setFolderOpen(false);
      setFolderName("");
      if (op.body.action === "recycle_items")
        toast.success(`已移入回收站 ${op.body.items?.length ?? 0} 项素材`);
      else if (op.body.action === "restore_items")
        toast.success(`已恢复 ${op.body.items?.length ?? 0} 项素材`);
      if (
        op.body.action === "update_item" &&
        detail &&
        detail.id === op.body.item_id
      ) {
        const changed = receipt.items?.find((item) => item.id === detail.id);
        if (changed && Number.isSafeInteger(changed.revision)) {
          setDetail({
            ...detail,
            favorite: op.body.metadata?.favorite ?? detail.favorite,
            revision: changed.revision!,
          });
          setLoading(true);
          setError("");
          setSelected([]);
          setCursor(undefined);
          setRetry((n) => n + 1);
        } else reload();
      } else reload();
    } catch (e) {
      setWriteError(mediaError(e));
      if (e instanceof RequestError && e.status >= 400 && e.status < 500) {
        setPendingOperation(null);
        onLock(false);
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  async function uploadedIntoFolder(asset?: API.AssetSummary) {
    if (filter.folder) {
      if (!asset?.id || !actorID) throw new RequestError("invalid_receipt");
      if (!uploadPlacement.current) {
        const [value, item] = await Promise.all([
          listMediaLibrary({
            scope: projectID ? "project" : "personal",
            project_id: projectID,
            page: 1,
            page_size: DEFAULT_PAGE_SIZE,
          }),
          getMediaLibraryItem({
            scope: projectID ? "project" : "personal",
            project_id: projectID,
            item_id: asset.id,
          }),
        ]);
        const base = requireLibraryPage(value, actorID, undefined, projectID);
        if (!base.folders.some((folder) => folder.id === filter.folder))
          throw new RequestError("not_found", 404);
        if (
          item.id !== asset.id ||
          !Number.isSafeInteger(item.revision) ||
          item.revision! < 0 ||
          item.catalog_state !== "active"
        )
          throw new RequestError("invalid_receipt");
        if (item.folder_id === filter.folder) {
          reload();
          return;
        }
        uploadPlacement.current = {
          base,
          key: crypto.randomUUID(),
          body: {
            scope,
            expected_revision: base.revision,
            action: "move_items",
            target_folder_id: filter.folder,
            items: [{ id: asset.id, revision: item.revision! }],
          },
        };
      }
      const placement = uploadPlacement.current;
      try {
        requireLibraryReceipt(
          await applyMediaLibraryCommand(placement.body, {
            headers: { "Idempotency-Key": placement.key },
          }),
          placement.base,
        );
        uploadPlacement.current = null;
      } catch (error) {
        // An uncertain result must replay the frozen command, never upload again.
        if (
          error instanceof RequestError &&
          error.status >= 400 &&
          error.status < 500
        )
          uploadPlacement.current = null;
        throw error;
      }
    }
    reload();
  }
  function favorite(item: LibraryItem) {
    if (!page) return;
    void command({
      scope,
      expected_revision: page.revision,
      action: "update_item",
      item_id: item.id,
      expected_item_revision: item.revision,
      metadata: {
        title: item.title,
        category: item.category,
        tags: item.tags,
        source_label: item.source_label,
        note: item.note,
        folder_id: item.folder_id ?? undefined,
        favorite: !item.favorite,
      },
    });
  }
  const selection = page?.items.filter((i) => selected.includes(i.id)) ?? [];
  const authenticated = !!session && !authRequired;
  const locked = saving || !!pendingOperation;
  const activeFolder = page?.folders.find((f) => f.id === filter.folder);
  return (
    <section
      ref={libraryElement}
      tabIndex={-1}
      className="media-library"
      data-layout={panel?.layout}
      aria-label="参考素材"
    >
      <LibraryToolbar
        writable={writable}
        personal={!projectID}
        panel={panel}
        filter={filter}
        onFilter={onFilter}
        onBack={onBack}
        disabled={!authenticated}
        locked={locked}
        batch={batch}
        batchActions={
          <div className="library-batch-actions">
            <Field orientation="horizontal">
              <Checkbox
                id="library-select-page"
                aria-label={usesCursor ? "选择已加载素材" : "选择本页全部素材"}
                checked={
                  selection.length > 0 &&
                  selection.length < (page?.items.length ?? 0)
                    ? "indeterminate"
                    : !!page?.items.length &&
                      selection.length === page.items.length
                }
                disabled={locked || loading || (page?.items.length ?? 0) > 200}
                onCheckedChange={(v) =>
                  setSelected(
                    v === true ? (page?.items.map((i) => i.id) ?? []) : [],
                  )
                }
              />
              <FieldLabel htmlFor="library-select-page">
                已选择 {selection.length} 项
              </FieldLabel>
            </Field>

            {panel ? (
              <CanvasToolbarButton
                aria-label={filter.trash ? "恢复" : "移入回收站"}
                title={filter.trash ? "恢复" : "移入回收站"}
                disabled={!selection.length || locked}
                onClick={() =>
                  setConfirm(filter.trash ? "restore_items" : "recycle_items")
                }
              >
                {filter.trash ? <RotateCw /> : <Trash2 />}
              </CanvasToolbarButton>
            ) : (
              <>
                <Button
                  size="lg"
                  className="max-md:min-h-11"
                  disabled={
                    !selection.length || selection.length > 200 || locked
                  }
                  variant="ghost"
                  onClick={() =>
                    setConfirm(filter.trash ? "restore_items" : "recycle_items")
                  }
                >
                  {filter.trash ? (
                    <RotateCw data-icon="inline-start" />
                  ) : (
                    <Trash2 data-icon="inline-start" />
                  )}
                  {filter.trash ? "恢复" : "移入回收站"}
                </Button>
                <Button
                  variant="ghost"
                  size="lg"
                  disabled={locked}
                  onClick={() => {
                    setBatch(false);
                    setSelected([]);
                  }}
                >
                  <X data-icon="inline-start" />
                  取消选择
                </Button>
              </>
            )}
          </div>
        }
        canCreateFolder={!!page && !loading}
        onBatch={() => {
          setBatch(!batch);
          setSelected([]);
        }}
        onFolder={() => setFolderOpen(true)}
        onUpload={() => setUpload(true)}
        onImport={
          writable && personalScope && projectID && !filter.trash
            ? () => setImporting(true)
            : undefined
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-6">
        {!authenticated ? (
          <ContentState
            className="library-login-state"
            icon={Folder}
            title="登录查看你的素材"
            actions={
              <Button size="lg" className="min-h-11 px-6" onClick={login}>
                登录 / 注册
              </Button>
            }
          />
        ) : (
          <>
            {writeError && (
              <FeedbackToast
                message={writeError}
                action={
                  saving
                    ? undefined
                    : {
                        label: pendingOperation ? "重试原操作" : "刷新素材版本",
                        onClick: () => {
                          if (pendingOperation) void command();
                          else {
                            setWriteError("");
                            reload();
                          }
                        },
                      }
                }
              />
            )}
            {page &&
              showPageContent &&
              !filter.trash &&
              !filter.folder &&
              page.folders.length > 0 && (
                <section className="library-folders" aria-label="我的文件夹">
                  <Item className="library-section-heading p-0">
                    <ItemContent>
                      <ItemTitle role="heading" aria-level={2}>
                        我的文件夹
                      </ItemTitle>
                    </ItemContent>
                    <ItemActions>
                      <ItemDescription>
                        {page.folders.length} 个文件夹
                      </ItemDescription>
                    </ItemActions>
                  </Item>
                  <ItemGroup
                    className="library-folder-grid"
                    role="group"
                    aria-label="文件夹"
                  >
                    {page.folders.map((f) => (
                      <Item asChild variant="muted" key={f.id}>
                        <Button
                          variant="ghost"
                          className="library-folder-card"
                          disabled={saving || !!pendingOperation}
                          onClick={() => onFilter({ ...filter, folder: f.id! })}
                        >
                          <ItemMedia variant="icon">
                            <Folder data-icon="inline-start" />
                          </ItemMedia>
                          <ItemContent className="min-w-0 items-start">
                            <ItemTitle className="max-w-full truncate">
                              {f.name}
                            </ItemTitle>
                            {typeof page.folder_counts?.[f.id!] ===
                              "number" && (
                              <ItemDescription>
                                {page.folder_counts[f.id!]} 个素材
                              </ItemDescription>
                            )}
                          </ItemContent>
                        </Button>
                      </Item>
                    ))}
                  </ItemGroup>
                </section>
              )}
            {((page && showPageContent) ||
              filter.favorite ||
              filter.trash ||
              filter.folder) && (
              <Item className="library-section-heading flex-nowrap p-0">
                {(filter.favorite || filter.trash || filter.folder) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="max-sm:min-h-11"
                    disabled={locked}
                    onClick={() =>
                      onFilter({
                        ...filter,
                        favorite: false,
                        trash: false,
                        folder:
                          filter.favorite || filter.trash ? filter.folder : "",
                      })
                    }
                  >
                    <ArrowLeft data-icon="inline-start" />
                    {filter.favorite || filter.trash
                      ? "返回素材"
                      : "返回全部素材"}
                  </Button>
                )}
                <ItemContent className="min-w-0">
                  <ItemTitle
                    role="heading"
                    aria-level={2}
                    className="max-w-full truncate"
                  >
                    {filter.trash
                      ? "回收站"
                      : activeFolder?.name ||
                        (filter.favorite
                          ? "收藏"
                          : `全部${kinds.find((k) => k.id === filter.kind)?.label ?? "素材"}`)}
                  </ItemTitle>
                </ItemContent>
                {page && showPageContent && (
                  <ItemActions>
                    <ItemDescription>共 {page.total} 个素材</ItemDescription>
                    {panel ? (
                      <CanvasToolbarButton
                        aria-label="刷新素材"
                        title="刷新素材"
                        disabled={locked}
                        onClick={reload}
                      >
                        <RotateCw />
                      </CanvasToolbarButton>
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="刷新素材"
                        disabled={locked}
                        onClick={reload}
                      >
                        <RotateCw />
                      </Button>
                    )}
                  </ItemActions>
                )}
              </Item>
            )}
            {loading && (!usesCursor || !page) ? (
              <ItemGroup
                className="asset-grid"
                role="status"
                aria-label="正在读取素材"
              >
                {[0, 1, 2, 3].map((n) => (
                  <Skeleton key={n} className="aspect-video rounded-xl" />
                ))}
              </ItemGroup>
            ) : error && !appendError ? (
              <ContentState
                className="library-login-state"
                state="error"
                title="无法读取素材"
                description={error}
                actions={<Button onClick={reload}>重试读取素材</Button>}
              />
            ) : page?.items.length === 0 ? (
              <ContentState
                className="library-login-state"
                icon={Folder}
                title={
                  filter.search
                    ? "没有匹配的素材"
                    : filter.trash
                      ? "回收站为空"
                      : filter.favorite
                        ? "暂无匹配的收藏"
                        : "这里还没有素材"
                }
              />
            ) : (
              <ItemGroup className="asset-grid">
                {page?.items.map((item) => (
                  <Card
                    key={item.id}
                    data-variant="media"
                    className="asset-card gap-2 bg-transparent py-0 shadow-none ring-0"
                    role="listitem"
                  >
                    <CardContent className="p-0">
                      <Button
                        variant="ghost"
                        className="asset-cover h-auto w-full p-0"
                        aria-label={`${batch ? "选择" : "查看"} ${item.title}`}
                        aria-pressed={
                          batch ? selected.includes(item.id) : undefined
                        }
                        disabled={batch && (locked || loading)}
                        onClick={(event) => {
                          if (batch)
                            setSelected((ids) =>
                              ids.includes(item.id)
                                ? ids.filter((id) => id !== item.id)
                                : [...ids, item.id],
                            );
                          else {
                            previewOpener.current = event.currentTarget;
                            setDetail(item);
                          }
                        }}
                      >
                        <AssetPreview projectID={projectID} item={item} />
                      </Button>
                    </CardContent>
                    {batch && (
                      <Checkbox
                        aria-label={`选择 ${item.title}`}
                        className="asset-selection after:-inset-3.5"
                        checked={selected.includes(item.id)}
                        disabled={locked || loading}
                        onCheckedChange={(v) =>
                          setSelected((ids) =>
                            v === true
                              ? [...ids, item.id]
                              : ids.filter((id) => id !== item.id),
                          )
                        }
                      />
                    )}
                    <CardHeader className="px-0">
                      <CardTitle
                        className="line-clamp-2 min-w-0 self-center [overflow-wrap:anywhere] whitespace-normal"
                        title={item.title}
                      >
                        {item.title}
                      </CardTitle>
                      {writable && !projectID && (
                        <CardAction className="row-span-1">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="max-md:size-11"
                            aria-label={`${item.favorite ? "取消收藏" : "收藏"} ${item.title}`}
                            aria-pressed={item.favorite}
                            disabled={
                              loading ||
                              saving ||
                              !!pendingOperation ||
                              filter.trash
                            }
                            onClick={() => favorite(item)}
                          >
                            <Heart
                              className={cn(item.favorite && "fill-current")}
                            />
                          </Button>
                        </CardAction>
                      )}
                      <CardDescription className="col-span-2">
                        {kinds.find((k) => k.id === item.kind)?.label ?? "素材"}
                        {item.media?.width
                          ? ` · ${item.media.width} × ${item.media.height}`
                          : ""}{" "}
                        · {item.source_label || sourceLabel}
                      </CardDescription>
                    </CardHeader>
                  </Card>
                ))}
              </ItemGroup>
            )}
            {panel && page && !error && (
              <ListPagination
                label="素材分页"
                compact={!!panel}
                current={pageIndex}
                pageSize={DEFAULT_PAGE_SIZE}
                total={page.total}
                disabled={loading || locked}
                onPageChange={(next) => {
                  setPageIndex(next);
                  setSelected([]);
                  setDetail(null);
                  setLoading(true);
                }}
              />
            )}
            {usesCursor && (
              <CollectionContinuation
                cursor={page?.next_cursor}
                loading={loading}
                disabled={locked}
                error={appendError ? error : undefined}
                onContinue={() => readMore(page?.next_cursor ?? undefined)}
                onRetry={() => readMore(cursor)}
                onRestart={
                  appendError && (errorStatus === 400 || errorStatus === 422)
                    ? reload
                    : undefined
                }
              />
            )}
            <Dialog
              open={!!detail}
              onOpenChange={(v) => {
                if (!v) setDetail(null);
              }}
            >
              <DialogContent
                className={cn(
                  "max-h-[90dvh] auto-rows-max grid-cols-1 overflow-y-auto overscroll-contain",
                  detail?.kind === "audio" ? "sm:max-w-lg" : "sm:max-w-4xl",
                )}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  (previewOpener.current?.isConnected
                    ? previewOpener.current
                    : libraryElement.current
                  )?.focus();
                }}
              >
                <DialogTitle className="min-w-0 pr-8 break-words">
                  {detail?.title}
                </DialogTitle>
                <DialogDescription className="min-w-0 break-words">
                  {sourceLabel} · {detail?.media?.file_name ?? detail?.kind}
                </DialogDescription>
                {detail && (
                  <>
                    <div
                      className={cn(
                        "relative flex w-full min-w-0 items-center justify-center overflow-hidden rounded-xl",
                        detail.kind === "audio"
                          ? "min-h-16"
                          : "aspect-video max-h-[60dvh] bg-background",
                      )}
                    >
                      <AssetPreview
                        key={detail.id}
                        projectID={projectID}
                        item={detail}
                        readOnly={!writable}
                        large
                      />
                    </div>
                    <Item className="p-0">
                      <ItemContent>
                        <ItemDescription>
                          {detail.media
                            ? `${(detail.media.byte_size ?? 0) / 1024 / 1024 < 0.01 ? "< 0.01" : ((detail.media.byte_size ?? 0) / 1024 / 1024).toFixed(2)} MB`
                            : ""}
                        </ItemDescription>
                      </ItemContent>
                      {writable && (
                        <ItemActions>
                          {!projectID && (
                            <Button
                              variant="ghost"
                              disabled={
                                saving || !!pendingOperation || filter.trash
                              }
                              onClick={() => favorite(detail)}
                            >
                              <Heart data-icon="inline-start" />
                              {detail.favorite ? "取消收藏" : "收藏"}
                            </Button>
                          )}
                          {!filter.trash && (
                            <DownloadButton
                              filename={detail.media?.file_name || detail.title}
                              load={() =>
                                downloadLibraryMediaAsset({
                                  item_id: detail.id,
                                  scope: projectID ? "project" : "personal",
                                  project_id: projectID,
                                })
                              }
                            >
                              <Download data-icon="inline-start" />
                              下载原件
                            </DownloadButton>
                          )}
                        </ItemActions>
                      )}
                    </Item>
                  </>
                )}
              </DialogContent>
            </Dialog>
            <Dialog
              open={folderOpen}
              onOpenChange={(v) => {
                if (!saving && !pendingOperation) setFolderOpen(v);
              }}
            >
              <DialogContent aria-describedby={undefined}>
                <DialogTitle>新建文件夹</DialogTitle>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (page && folderName.trim())
                      void command({
                        scope,
                        expected_revision: page.revision,
                        action: "create_folder",
                        folder: {
                          name: folderName.trim(),
                          parent_id: undefined,
                          style: projectID ? "compact" : "",
                          theme: projectID ? "pearl" : "",
                        },
                      });
                  }}
                >
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="library-folder-name">
                        文件夹名称
                      </FieldLabel>
                      <Input
                        id="library-folder-name"
                        name="folder_name"
                        autoComplete="off"
                        value={folderName}
                        maxLength={40}
                        disabled={saving || !!pendingOperation}
                        onChange={(e) => setFolderName(e.target.value)}
                      />
                      <FieldDescription>最多 40 个字符</FieldDescription>
                    </Field>
                  </FieldGroup>
                  <DialogFooter className="mt-5">
                    <Button
                      type="submit"
                      disabled={
                        saving || !!pendingOperation || !folderName.trim()
                      }
                    >
                      创建文件夹
                    </Button>
                  </DialogFooter>
                </form>
                {writeError && <FeedbackToast message={writeError} />}
                {pendingOperation && !saving && (
                  <Button onClick={() => void command()}>重试原操作</Button>
                )}
              </DialogContent>
            </Dialog>
            <AlertDialog
              open={!!confirm}
              onOpenChange={(v) => {
                if (!v && !saving && !pendingOperation) setConfirm(null);
              }}
            >
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {confirm === "restore_items"
                      ? "恢复所选素材？"
                      : `将 ${selection.length} 项素材移入回收站？`}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {confirm === "restore_items"
                      ? `将处理已选择的 ${selection.length} 项素材。恢复后可在素材列表中继续使用。`
                      : "移入回收站后可以恢复。"}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={saving || !!pendingOperation}>
                    取消
                  </AlertDialogCancel>
                  <AlertDialogAction
                    variant={
                      confirm === "recycle_items" ? "destructive" : "default"
                    }
                    disabled={saving}
                    onClick={(event) => {
                      event.preventDefault();
                      if (page && confirm)
                        void command({
                          scope,
                          expected_revision: page.revision,
                          action: confirm,
                          items: selection.map((i) => ({
                            id: i.id,
                            revision: i.revision,
                          })),
                        });
                    }}
                  >
                    {saving
                      ? "正在处理…"
                      : pendingOperation
                        ? "重试原操作"
                        : "确认"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            {importing &&
              writable &&
              actorID &&
              projectID &&
              personalScope &&
              team?.kind === "team" && (
                <PersonalLibraryPicker
                  owner={{ actorId: actorID, scopeId: team.id }}
                  copyTarget={team.name}
                  allowedKinds={[filter.kind]}
                  onClose={() => setImporting(false)}
                  onSelect={async (items) => {
                    const controller = new AbortController();
                    copyRequest.current?.abort();
                    copyRequest.current = controller;
                    const signal = AbortSignal.any([
                      controller.signal,
                      AbortSignal.timeout(60000),
                    ]);
                    const pins = items.map(
                      ({ id, revision, asset_id, media }) => ({
                        id,
                        revision,
                        asset_id,
                        asset_revision: media.revision,
                      }),
                    );
                    if (
                      !copy.current ||
                      JSON.stringify(copy.current.pins) !== JSON.stringify(pins)
                    ) {
                      copy.current = await createPersonalReferenceCopy(
                        projectID,
                        pins,
                        actorID,
                        signal,
                        personalScope,
                        team.id,
                      );
                    }
                    await executePersonalReferenceCopy(copy.current, signal);
                    signal.throwIfAborted();
                    copy.current = null;
                    reload();
                  }}
                />
              )}
            {upload && (
              <UploadDialog
                projectID={projectID}
                onClose={() => {
                  uploadPlacement.current = null;
                  setUpload(false);
                }}
                onUploaded={uploadedIntoFolder}
                destinationLabel={activeFolder?.name}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}
export function ReferenceLibrary({
  syncFilter,
  onBack,
  onLockChange,
  initialFilter,
  embedded,
  refreshKey,
}: {
  onBack?: false | (() => void);
  initialFilter?: Filter;
  onLockChange?: (locked: boolean) => void;
  syncFilter?: (value: Filter) => void;
  embedded?: boolean;
  refreshKey?: number;
}) {
  const { selected } = useSpace();
  const team = selected?.kind === "team" ? selected : undefined;
  const container = useInsightRead(
    JSON.stringify([team?.id, team?.writable]),
    async (signal) => {
      if (!team) return null;
      try {
        return requireProject(await ensureIndependentCreation({ signal }));
      } catch (cause) {
        if (
          !team.writable &&
          cause instanceof RequestError &&
          cause.code === "creation_context_empty"
        )
          return null;
        throw cause;
      }
    },
  );
  const [filter, setFilter] = useState<Filter>(
    initialFilter ?? {
      kind: "image",
      search: "",
      favorite: false,
      trash: false,
      folder: "",
      order: "updated_desc",
      recent: false,
    },
  );
  const [search, setSearch] = useState(initialFilter?.search ?? "");
  const [locked, setLocked] = useState(false);
  const [layout, setLayout] = useState<CanvasAssetLayout>("grid");
  useEffect(() => {
    onLockChange?.(locked);
    return () => onLockChange?.(false);
  }, [locked, onLockChange]);
  useEffect(() => {
    syncFilter?.(filter);
  }, [filter, syncFilter]);
  const pageSearch = useMemo(
    () => ({
      value: search,
      onValueChange: setSearch,
      onSearch: (value: string) => {
        if (!locked) setFilter((f) => ({ ...f, search: value.trim() }));
      },
      label: "搜索参考素材",
      disabled: locked,
    }),
    [search, locked],
  );
  function clearSearch() {
    setSearch("");
    setFilter((current) => ({ ...current, search: "" }));
  }
  const library =
    team && !container.data ? (
      container.pending ? (
        <ContentState state="loading" title="正在读取团队素材" />
      ) : (
        <ContentState
          state={container.error ? "error" : "empty"}
          title={
            container.error ? "团队素材暂时无法读取" : "暂无可查看的团队素材"
          }
          actions={
            <Button variant="outline" onClick={container.refresh}>
              重新读取
            </Button>
          }
        />
      )
    ) : (
      <Library
        key={JSON.stringify([selected?.id, selected?.writable, filter])}
        writable={selected?.writable ?? true}
        projectID={team ? container.data?.id : undefined}
        filter={filter}
        onFilter={setFilter}
        onLock={setLocked}
        onBack={onBack}
        panel={
          embedded
            ? {
                layout,
                onLayoutChange: setLayout,
                search: (
                  <CanvasAssetSearch
                    label={pageSearch.label}
                    value={search}
                    disabled={locked}
                    onChange={setSearch}
                    onSubmit={() => pageSearch.onSearch(search)}
                    onClear={clearSearch}
                  />
                ),
              }
            : undefined
        }
        refreshKey={refreshKey}
      />
    );
  if (embedded)
    return <div className="canvas-reference-library">{library}</div>;
  const content = (
    <>
      <PageToolbar portal slot="header-actions">
        <ProductInlineSearch search={pageSearch} />
      </PageToolbar>
      {library}
    </>
  );
  return onBack === false ? (
    content
  ) : (
    <PageLayout screen="assets" hideSearch>
      {content}
    </PageLayout>
  );
}
