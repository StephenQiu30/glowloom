"use client";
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
} from "@/components/ui/alert-dialog";
import { AppAlertDialogContent as AlertDialogContent } from "@/components/shared-ui/alert-dialog";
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
import { useOptionalSession } from "@/components/auth/session";
import { RequestError } from "@/lib/request";
import { AppButton as Button } from "@/components/shared-ui/button";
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
import { DataPagination } from "@/components/media/data-pagination";
import { Input } from "@/components/ui/input";
import {
  CardContent,
  CardHeader,
  CardAction,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { AppCard as Card } from "@/components/shared-ui/card";
import { AppSkeleton as Skeleton } from "@/components/shared-ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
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
import { UploadDialog } from "@/components/media/upload-dialog";
import {
  LibraryToolbar,
  mediaKinds as kinds,
  type LibraryFilter as Filter,
} from "./library-toolbar";
import { writeReferenceLocation } from "./asset-location";
function Library({
  filter,
  onFilter,
  onLock,
  onClearSearch,
  onBack,
  panel,
  refreshKey,
}: {
  filter: Filter;
  onFilter: (filter: Filter) => void;
  onLock: (locked: boolean) => void;
  onClearSearch: () => void;
  onBack?: () => void;
  panel?: ComponentProps<typeof LibraryToolbar>["panel"];
  refreshKey?: number;
}) {
  const session = useOptionalSession();
  const login = useLoginDialog();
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
        scope: "personal",
        kind: filter.kind,
        search: filter.search,
        favorite_only: filter.favorite,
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
  }, [filter, actorID, pageIndex, retry, refreshKey, usesCursor, cursor]);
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
    if (!page || busy.current) return;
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
            scope: "personal",
            page: 1,
            page_size: DEFAULT_PAGE_SIZE,
          }),
          getMediaLibraryItem({ scope: "personal", item_id: asset.id }),
        ]);
        const base = requireLibraryPage(value, actorID);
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
            scope: { kind: "personal" },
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
      scope: { kind: "personal" },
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
                  className="max-md:min-h-11"
                  disabled={
                    !selection.length || selection.length > 200 || locked
                  }
                  variant="ghost"
                  onClick={() =>
                    setConfirm(filter.trash ? "restore_items" : "recycle_items")
                  }
                >
                  {filter.trash ? <RotateCw /> : <Trash2 />}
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
            {filter.search && (
              <Item
                className="flex-nowrap p-0"
                role="group"
                aria-label="当前搜索条件"
              >
                <ItemContent className="min-w-0 break-all">
                  搜索：{filter.search}
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="ghost"
                    disabled={locked}
                    onClick={onClearSearch}
                  >
                    <X data-icon="inline-start" />
                    清除搜索
                  </Button>
                </ItemActions>
              </Item>
            )}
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
                    size="lg"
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
                        size="icon-lg"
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
                description={
                  filter.search
                    ? "试试其他关键词，或调整筛选条件。"
                    : filter.trash
                      ? "移入回收站的素材会显示在这里。"
                      : filter.favorite
                        ? "调整筛选，或返回素材继续浏览。"
                        : "上传素材，开始积累你的创作灵感。"
                }
              />
            ) : (
              <ItemGroup className="asset-grid">
                {page?.items.map((item) => (
                  <Card
                    key={item.id}
                    variant="media"
                    className="asset-card"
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
                        <AssetPreview item={item} />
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
                        className="min-w-0 self-center truncate"
                        title={item.title}
                      >
                        {item.title}
                      </CardTitle>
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
                      <CardDescription className="col-span-2">
                        {kinds.find((k) => k.id === item.kind)?.label ?? "素材"}
                        {item.media?.width
                          ? ` · ${item.media.width} × ${item.media.height}`
                          : ""}{" "}
                        · {item.source_label || "个人素材"}
                      </CardDescription>
                    </CardHeader>
                  </Card>
                ))}
              </ItemGroup>
            )}
            {panel && page && !error && (
              <DataPagination
                label="素材分页"
                compact={!!panel}
                page={pageIndex}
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
                className="max-h-[90dvh] overflow-y-auto overscroll-contain sm:max-w-4xl"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  (previewOpener.current?.isConnected
                    ? previewOpener.current
                    : libraryElement.current
                  )?.focus();
                }}
              >
                <DialogTitle className="min-w-0 break-words">
                  {detail?.title}
                </DialogTitle>
                <DialogDescription className="min-w-0 break-words">
                  个人素材 · {detail?.media?.file_name ?? detail?.kind}
                </DialogDescription>
                {detail && (
                  <>
                    <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-background">
                      <AssetPreview key={detail.id} item={detail} large />
                    </div>
                    <Item className="p-0">
                      <ItemContent>
                        <ItemDescription>
                          {detail.media
                            ? `${(detail.media.byte_size ?? 0) / 1024 / 1024 < 0.01 ? "< 0.01" : ((detail.media.byte_size ?? 0) / 1024 / 1024).toFixed(2)} MB`
                            : ""}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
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
                        {!filter.trash && (
                          <DownloadButton
                            filename={detail.media?.file_name || detail.title}
                            load={() =>
                              downloadLibraryMediaAsset({
                                item_id: detail.id,
                                scope: "personal",
                              })
                            }
                          >
                            <Download data-icon="inline-start" />
                            下载原件
                          </DownloadButton>
                        )}
                      </ItemActions>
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
                        scope: { kind: "personal" },
                        expected_revision: page.revision,
                        action: "create_folder",
                        folder: {
                          name: folderName.trim(),
                          parent_id: undefined,
                          style: "",
                          theme: "",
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
                          scope: { kind: "personal" },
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
            {upload && (
              <UploadDialog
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
function ReferenceAssets({
  onBack,
  initialFilter,
  embedded,
  refreshKey,
}: {
  onBack?: () => void;
  initialFilter?: Filter;
  embedded?: boolean;
  refreshKey?: number;
}) {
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
    if (embedded) return;
    const url = new URL(window.location.href);
    url.search = writeReferenceLocation(filter, url.searchParams);
    if (url.href !== window.location.href)
      window.history.replaceState(null, "", url);
  }, [embedded, filter]);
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
  const library = (
    <Library
      key={JSON.stringify(filter)}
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
      onClearSearch={clearSearch}
    />
  );
  if (embedded)
    return <div className="canvas-reference-library">{library}</div>;
  return (
    <PageLayout screen="assets" fullBleed search={pageSearch}>
      {library}
    </PageLayout>
  );
}

export function ReferenceAssetsPage({
  onBack,
  initialFilter,
}: {
  onBack?: () => void;
  initialFilter?: Filter;
}) {
  return <ReferenceAssets onBack={onBack} initialFilter={initialFilter} />;
}

export function ReferenceAssetsPanel({ refreshKey }: { refreshKey?: number }) {
  return <ReferenceAssets embedded refreshKey={refreshKey} />;
}
