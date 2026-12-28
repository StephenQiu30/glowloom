"use client";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import { getSubjectVersion } from "@/api/subjects";
import { requireCanvasSubjectVersion } from "@/components/canvas/lib/canvas-subject-source";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import {
  ProjectPickerSubjects,
  ProjectPickerCanvases,
} from "./project-picker-sources";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import {
  AudioLines,
  Box,
  Check,
  FolderOpen,
  FileText,
  ImageIcon,
  Search,
  Upload,
  VideoIcon,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Card,
} from "@/components/ui/card";

import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { getMediaLibraryItem, listMediaLibrary } from "@/api/media";
import { ProjectMediaPreview } from "@/components/media/project-media";
import {
  readProjectMediaPreview,
  requireLiveProjectMediaPreview,
} from "@/components/media/project-preview";
import { UploadDialog } from "@/components/media/upload-dialog";
import { captureRequestContext, RequestError } from "@/lib/request";
import "./project-asset-dialog.css";
import {
  defaultProjectPickerFilter,
  projectPickerFilterForKind,
  projectPickerQuery,
  requireProjectPickerPage,
  type ProjectPickerFilter,
  type ProjectPickerAsset,
} from "./project-picker";
import { ProjectPickerFilters } from "./project-picker-filters";

const mediaKinds = [
  { value: "image", label: "图片", icon: ImageIcon },
  { value: "video", label: "视频", icon: VideoIcon },
  { value: "audio", label: "音频", icon: AudioLines },
  { value: "model", label: "3D", icon: Box },
  { value: "document", label: "文档", icon: FileText },
];

export function ProjectAssetDialog({
  projectID,
  initialTab = "assets",
  initialKind = "image",
  onClose,
  onAdd,
  ownerSignal,
  onUnifiedSubject,
  browseSources = false,
  dramaLibrary = false,
  reference = false,
  allowDocumentSelection = false,
  allowedKinds,
  selectionLimit,
  confirmLabel,
  canvasPresentation = false,
  initialUpload = false,
  onCloseAutoFocus,
  dialogTitle,
}: {
  projectID: string;
  initialTab?: "assets" | "subjects";
  initialKind?: string;
  onCloseAutoFocus?: (event: Event) => void;
  onClose: () => void;
  onAdd: (
    assets: API.AssetSummary[],
    urls?: ReadonlyMap<string, string>,
  ) => void | Promise<void>;
  ownerSignal?: AbortSignal;
  reference?: boolean;
  allowDocumentSelection?: boolean;
  allowedKinds?: readonly string[];
  selectionLimit?: number;
  confirmLabel?: string;
  canvasPresentation?: boolean;
  initialUpload?: boolean;
  dialogTitle?: string;
  onUnifiedSubject?: (subject: UnifiedSubject) => void | Promise<void>;
  browseSources?: boolean;
  dramaLibrary?: boolean;
}) {
  const sessionIdentity = useOptionalSession();
  const space = useSpace();
  const { context: dialogContext, current: dialogCurrent } =
    useRequestDialogContext(onClose);
  const [unifiedSubject, setUnifiedSubject] = useState<UnifiedSubject | null>(
    null,
  );
  const limit = reference ? 1 : (selectionLimit ?? 24);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(defaultProjectPickerFilter);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  const confirmLock = useRef(false);
  const confirmRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => confirmRequest.current?.abort(), [projectID]);
  const [dramaSource, setDramaSource] = useState(false);
  const showSubjects = !!onUnifiedSubject || browseSources;
  const [selectedTab, setTab] = useState<"assets" | "subjects" | "canvases">(
    initialTab,
  );
  const tab =
    (selectedTab === "subjects" && !showSubjects) ||
    (selectedTab === "canvases" && !browseSources)
      ? "assets"
      : selectedTab;
  const [kind, setKind] = useState(initialKind);
  const [selected, setSelected] = useState<ProjectPickerAsset[]>([]);
  const [upload, setUpload] = useState(false);
  useEffect(() => {
    if (!initialUpload) return;
    // Mount the picker modal first so Radix keeps the upload modal accessible.
    const frame = requestAnimationFrame(() => {
      if (dialogContext.isCurrent()) setUpload(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [dialogContext, initialUpload]);
  const [revision, setRevision] = useState(0);
  const allowDocuments = reference && allowDocumentSelection;
  function toggle(asset: ProjectPickerAsset) {
    if (asset.kind === "document" && !allowDocuments) return;
    setSelected((items) =>
      items.some((i) => i.id === asset.id)
        ? items.filter((i) => i.id !== asset.id)
        : limit === 1
          ? [asset]
          : items.length < limit
            ? [...items, asset]
            : items,
    );
  }
  if (!dialogCurrent) return null;
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !confirmLock.current) onClose();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          showCloseButton={!confirming}
          onCloseAutoFocus={onCloseAutoFocus}
          className="canvas-material-dialog sm:max-w-[800px]"
          data-canvas-picker={canvasPresentation || undefined}
          data-canvas-no-zoom
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>
              {dialogTitle ?? (reference ? "选择参考素材" : "参考素材")}
            </DialogTitle>
          </DialogHeader>
          <Tabs
            value={dramaSource ? "drama" : tab}
            onValueChange={(value) => {
              if (dramaLibrary) {
                setSelected([]);
                setUnifiedSubject(null);
                setDramaSource(value === "drama");
                setFilter({
                  ...defaultProjectPickerFilter,
                  origin: value === "drama" ? "generated" : "",
                });
                setQuery("");
                if (value === "drama") {
                  setTab("assets");
                  return;
                }
              }
              if (
                value === "assets" ||
                value === "subjects" ||
                value === "canvases"
              )
                setTab(value);
            }}
            className="min-h-0 min-w-0 flex-1"
            inert={confirming}
          >
            <TabsList aria-label="素材来源">
              <TabsTrigger value="assets">
                {dramaLibrary ? "素材" : "资产"}
              </TabsTrigger>

              {showSubjects && <TabsTrigger value="subjects">主体</TabsTrigger>}
              {dramaLibrary && (
                <TabsTrigger value="drama">短剧素材</TabsTrigger>
              )}
              {browseSources && (
                <TabsTrigger value="canvases">画布</TabsTrigger>
              )}
            </TabsList>
            <TabsContent
              value={dramaSource ? "drama" : "assets"}
              className="flex min-h-0 flex-col gap-4"
            >
              {dramaSource && (
                <Tabs
                  value={filter.origin}
                  onValueChange={(v) => {
                    if (v === "upload" || v === "generated") {
                      setFilter({ ...filter, origin: v });
                      setSelected([]);
                    }
                  }}
                >
                  <TabsList aria-label="来源">
                    <TabsTrigger value="generated">AI 生成</TabsTrigger>
                    <TabsTrigger value="upload">我上传的</TabsTrigger>
                  </TabsList>
                </Tabs>
              )}
              <div className="flex max-h-[40dvh] shrink-0 flex-col gap-2 overflow-y-auto">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ToggleGroup
                    className="max-w-full flex-wrap"
                    type="single"
                    value={kind}
                    onValueChange={(v) => {
                      if (v) {
                        setKind(v);
                        setFilter((previous) =>
                          projectPickerFilterForKind(previous, v),
                        );
                      }
                    }}
                    aria-label="素材类型"
                  >
                    {mediaKinds
                      .filter(
                        (k) =>
                          (!reference || k.value === initialKind) &&
                          (!allowedKinds || allowedKinds.includes(k.value)),
                      )
                      .map(({ value, label, icon: Icon }) => (
                        <ToggleGroupItem key={value} value={value}>
                          {!canvasPresentation && (
                            <Icon data-icon="inline-start" />
                          )}
                          {label}
                        </ToggleGroupItem>
                      ))}
                  </ToggleGroup>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (dialogContext.isCurrent()) setUpload(true);
                    }}
                  >
                    <Upload data-icon="inline-start" />
                    上传素材
                  </Button>
                </div>
                <div className="flex min-w-0 flex-wrap items-end gap-2">
                  <InputGroup className="min-w-0 grow basis-48">
                    <InputGroupAddon>
                      <Search />
                    </InputGroupAddon>
                    <InputGroupInput
                      aria-label={dramaLibrary ? "搜索素材" : "搜索项目素材"}
                      placeholder={dramaLibrary ? "搜索" : "搜索项目素材"}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    {query && (
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-xs"
                          aria-label="清除搜索"
                          title="清除搜索"
                          onClick={() => setQuery("")}
                        >
                          <X aria-hidden="true" />
                        </InputGroupButton>
                      </InputGroupAddon>
                    )}
                  </InputGroup>
                  {!dramaSource && (
                    <ProjectPickerFilters
                      kind={kind}
                      value={filter}
                      onChange={setFilter}
                    />
                  )}
                </div>
              </div>
              <MaterialList
                key={JSON.stringify([
                  sessionIdentity?.actor.id,
                  space.selected?.id,
                  projectID,
                  kind,
                  revision,
                  query,
                  filter,
                ])}
                projectID={projectID}
                dialogContext={dialogContext}
                actorID={sessionIdentity?.actor.id}
                kind={kind}
                selected={selected}
                onToggle={toggle}
                query={query}
                filter={filter}
                limit={limit}
                canvasPresentation={canvasPresentation}
                allowDocuments={allowDocuments}
                onSelectPage={(items) =>
                  setSelected((previous) =>
                    [
                      ...new Map(
                        [...previous, ...items].map((a) => [a.id, a]),
                      ).values(),
                    ].slice(0, limit),
                  )
                }
              />
            </TabsContent>
            {showSubjects && (
              <TabsContent
                value="subjects"
                className="min-h-0 overflow-auto"
                data-canvas-wheel-scroll
              >
                {sessionIdentity && space.selected?.id ? (
                  <ProjectPickerSubjects
                    key={`${sessionIdentity.actor.id}/${space.selected.id}`}
                    actorID={sessionIdentity.actor.id}
                    scopeID={space.selected.id}
                    selected={unifiedSubject?.id}
                    onSelect={setUnifiedSubject}
                  />
                ) : (
                  <ContentState state="empty" title="请选择创作空间" />
                )}
              </TabsContent>
            )}
            {browseSources && (
              <TabsContent
                value="canvases"
                className="flex min-h-0 flex-1 flex-col"
              >
                <ProjectPickerCanvases dialogContext={dialogContext} />
              </TabsContent>
            )}
          </Tabs>
          {confirmError && <FeedbackToast message={confirmError} />}
          <DialogFooter className="canvas-material-footer">
            <p
              className="mr-auto text-xs text-muted-foreground"
              aria-live="polite"
            >
              {tab === "assets"
                ? dramaLibrary
                  ? `已选择 ${selected.length} 个素材`
                  : `已选择 ${selected.length} 个素材（最多 ${limit} 个）`
                : tab === "canvases"
                  ? "整张画布暂不可添加"
                  : unifiedSubject
                    ? `已选择：${unifiedSubject.name}`
                    : "请选择一个主体"}
            </p>
            {tab === "assets" && selected.length > 0 && (
              <Button
                variant="ghost"
                disabled={confirming}
                onClick={() => setSelected([])}
              >
                清空选择
              </Button>
            )}
            <Button variant="outline" disabled={confirming} onClick={onClose}>
              取消
            </Button>
            <Button
              disabled={
                confirming ||
                (tab === "assets"
                  ? !selected.length
                  : tab === "canvases"
                    ? true
                    : !onUnifiedSubject ||
                      !unifiedSubject ||
                      unifiedSubject.owner_scope_id !== space.selected?.id)
              }
              onClick={async () => {
                if (
                  confirmLock.current ||
                  ownerSignal?.aborted ||
                  !dialogContext.isCurrent()
                )
                  return;
                confirmLock.current = true;
                setConfirming(true);
                setConfirmError("");
                const controller = new AbortController();
                confirmRequest.current = controller;
                const { signal, isCurrent } = dialogContext.withSignal(
                  ownerSignal
                    ? AbortSignal.any([ownerSignal, controller.signal])
                    : controller.signal,
                );
                try {
                  if (tab === "assets") {
                    if (
                      !allowDocuments &&
                      selected.some((asset) => asset.kind === "document")
                    )
                      throw new Error("文档暂不可用于本次操作。");
                    const verified = await Promise.all(
                      selected.map(async (asset) => {
                        if (asset.kind === "document") {
                          if (!asset.libraryItemID)
                            throw new Error("请从项目文档列表重新选择。");
                          const detail = await getMediaLibraryItem(
                            {
                              scope: "project",
                              project_id: projectID,
                              item_id: asset.libraryItemID,
                            },
                            { signal },
                          );
                          const current = detail.media;
                          if (
                            detail.id !== asset.libraryItemID ||
                            detail.asset_id !== asset.id ||
                            detail.catalog_state !== "active" ||
                            detail.kind !== "document" ||
                            !current ||
                            current.id !== asset.id ||
                            current.kind !== "document" ||
                            !Number.isSafeInteger(current.revision) ||
                            current.revision! < 1 ||
                            current.revision !== asset.revision
                          )
                            throw new Error(
                              "素材权限或版本已变化，请重新选择。",
                            );
                          return {
                            asset: {
                              ...current,
                              project_id: projectID,
                              width: current.width ?? undefined,
                              height: current.height ?? undefined,
                              duration_ms: current.duration_ms ?? undefined,
                            },
                          };
                        }
                        if (!asset.id || !asset.kind || asset.revision == null)
                          throw new Error("素材权限或版本已变化，请重新选择。");
                        return readProjectMediaPreview(
                          projectID,
                          asset.id,
                          signal,
                          {
                            expected: {
                              kind: asset.kind,
                              revision: asset.revision,
                            },
                          },
                        );
                      }),
                    );
                    if (!isCurrent()) return;
                    const urls = new Map<string, string>();
                    for (const item of verified) {
                      if ("expiresAt" in item && item.asset.id) {
                        requireLiveProjectMediaPreview(item);
                        urls.set(item.asset.id, item.url);
                      }
                    }
                    await onAdd(
                      verified.map((item) => item.asset),
                      urls,
                    );
                  } else if (
                    tab === "subjects" &&
                    unifiedSubject &&
                    onUnifiedSubject &&
                    space.selected?.id
                  ) {
                    const verified = requireCanvasSubjectVersion(
                      await getSubjectVersion(
                        {
                          id: unifiedSubject.id,
                          version: unifiedSubject.version_id,
                        },
                        { signal },
                      ),
                      space.selected.id,
                      {
                        subject_id: unifiedSubject.id,
                        version_id: unifiedSubject.version_id,
                      },
                    );
                    if (!isCurrent()) return;
                    await onUnifiedSubject(verified);
                  }
                } catch (error) {
                  if (isCurrent())
                    setConfirmError(
                      error instanceof RequestError
                        ? tab === "assets" && error.code === "invalid_receipt"
                          ? "素材权限或版本已变化，请重新选择。"
                          : readErrorMessage(error)
                        : error instanceof Error
                          ? error.message
                          : "素材暂不可用，请重试。",
                    );
                } finally {
                  controller.abort();
                  if (confirmRequest.current === controller) {
                    confirmRequest.current = null;
                    confirmLock.current = false;
                    if (dialogContext.isCurrent()) setConfirming(false);
                  }
                }
              }}
            >
              {confirming
                ? "正在核验…"
                : tab === "assets"
                  ? reference
                    ? "添加为参考"
                    : (confirmLabel ?? "添加到画布")
                  : tab === "canvases"
                    ? "暂不可添加"
                    : dramaLibrary
                      ? "确认"
                      : "添加主体"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {upload && (
        <UploadDialog
          projectID={projectID}
          onClose={() => setUpload(false)}
          onUploaded={(asset) => {
            setUpload(false);
            if (!dialogContext.isCurrent()) return;
            setRevision((v) => v + 1);
            if (
              asset &&
              [
                "image",
                "video",
                "audio",
                "model",
                ...(allowDocuments ? ["document"] : []),
              ].includes(asset.kind ?? "")
            ) {
              if (
                (reference && asset.kind !== initialKind) ||
                (allowedKinds && !allowedKinds.includes(asset.kind ?? ""))
              ) {
                setConfirmError(
                  "素材已上传到项目，但类型与当前参考不符，请选择对应类型的素材。",
                );
                return;
              }
              setConfirmError("");
              setQuery("");
              setKind(asset.kind!);
              setFilter((previous) =>
                projectPickerFilterForKind(previous, asset.kind!),
              );
              if (asset.kind === "document") {
                // Only a catalogue row carries the identity needed for document revalidation.
                setSelected([]);
                return;
              }
              setSelected((items) =>
                limit === 1
                  ? [asset]
                  : items.length < limit &&
                      !items.some((i) => i.id === asset.id)
                    ? [...items, asset]
                    : items,
              );
            }
          }}
        />
      )}
    </>
  );
}

function MaterialList({
  projectID,
  dialogContext,
  actorID,
  kind,
  selected,
  onToggle,
  query,
  filter,
  onSelectPage,
  limit,
  canvasPresentation,
  allowDocuments,
}: {
  projectID: string;
  dialogContext: ReturnType<typeof captureRequestContext>;
  actorID?: string;
  kind: string;
  selected: ProjectPickerAsset[];
  onToggle: (asset: ProjectPickerAsset) => void;
  query: string;
  filter: ProjectPickerFilter;
  limit: number;
  canvasPresentation?: boolean;
  allowDocuments: boolean;
  onSelectPage: (assets: ProjectPickerAsset[]) => void;
}) {
  const [items, setItems] = useState<ProjectPickerAsset[]>([]);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [pageIndex, setPageIndex] = useState(1);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const request = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const read = useCallback(
    async (index: number, signal: AbortSignal) =>
      requireProjectPickerPage(
        await listMediaLibrary(
          projectPickerQuery(projectID, kind, query, index, filter, pageSize),
          { signal },
        ),
        projectID,
        kind,
        index,
        actorID,
        pageSize,
      ),
    [projectID, kind, query, filter, pageSize, actorID],
  );
  useEffect(() => {
    if (!dialogContext.isCurrent()) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal, isCurrent } = captureRequestContext(controller.signal);
    const timer = setTimeout(
      () => {
        if (!isCurrent()) return;
        void read(1, signal)
          .then((page) => {
            if (!isCurrent()) return;
            setItems(page.items);
            setPageIndex(page.page);
            setTotal(page.total);
            setHasMore(page.hasMore);
            setError("");
          })
          .catch((e) => {
            if (isCurrent()) setError(readErrorMessage(e));
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      },
      query ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
      request.current?.abort();
    };
  }, [dialogContext, query, read, retry]);
  async function more() {
    if (busy.current || loading || !hasMore || !dialogContext.isCurrent())
      return;
    busy.current = true;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    const { signal, isCurrent } = captureRequestContext(controller.signal);
    try {
      const page = await read(pageIndex + 1, signal);
      if (!isCurrent()) return;
      setItems((previous) => [
        ...new Map(
          [...previous, ...page.items!].map((a) => [a.id, a]),
        ).values(),
      ]);
      setPageIndex(page.page);
      setTotal(page.total);
      setHasMore(page.hasMore);
    } catch (e) {
      if (isCurrent()) setError(readErrorMessage(e));
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  const filtered = items;
  const Icon = mediaKinds.find((k) => k.value === kind)!.icon;
  return (
    <>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {loading
            ? query
              ? "正在搜索当前项目…"
              : "正在读取素材…"
            : error
              ? "读取未完成"
              : `${total} 个结果，已加载 ${filtered.length} 个`}
        </span>
        {limit > 1 && (
          <Button
            variant="ghost"
            size="sm"
            disabled={
              (kind === "document" && !allowDocuments) ||
              loading ||
              !filtered.length ||
              selected.length >= limit
            }
            onClick={() => onSelectPage(filtered)}
          >
            选择本页
          </Button>
        )}
      </div>
      {kind === "document" && !allowDocuments && (
        <p className="text-xs text-muted-foreground">
          可浏览项目文档；文档解析与添加到画布尚未接入。
        </p>
      )}
      <div className="canvas-material-content" data-canvas-wheel-scroll>
        {error && !loading && (
          <ContentState
            state="error"
            title="素材暂时无法读取"
            description={error}
            actions={
              <Button
                onClick={() => {
                  if (!dialogContext.isCurrent()) return;
                  setError("");
                  setLoading(true);
                  setRetry((v) => v + 1);
                }}
              >
                重试
              </Button>
            }
          />
        )}
        <div className="canvas-material-grid">
          {filtered.map((a) => {
            const chosen = selected.some((i) => i.id === a.id);
            return (
              <Button
                variant="ghost"
                key={a.id}
                type="button"
                className="canvas-material-card h-auto p-0 whitespace-normal"
                aria-label={`选择素材 ${a.file_name || "未命名素材"}`}
                aria-pressed={chosen}
                disabled={
                  (kind === "document" && !allowDocuments) ||
                  (limit > 1 && !chosen && selected.length >= limit)
                }
                onClick={() => onToggle(a)}
              >
                <Card data-variant="media" className="w-full">
                  <CardContent>
                    <div className="canvas-material-preview">
                      {kind === "image" || kind === "video" ? (
                        <ProjectMediaPreview
                          projectID={projectID}
                          id={a.id!}
                          kind={kind}
                          fit={canvasPresentation ? "contain" : undefined}
                        />
                      ) : (
                        <Icon />
                      )}
                      {chosen && (
                        <span className="canvas-material-check">
                          <Check />
                        </span>
                      )}
                    </div>
                  </CardContent>
                  <CardHeader>
                    <CardTitle>{a.file_name || "未命名素材"}</CardTitle>
                    <CardDescription>
                      {kind === "image" || kind === "video"
                        ? `${a.width ?? "—"} × ${a.height ?? "—"}`
                        : kind === "model"
                          ? "GLB 模型"
                          : kind === "document"
                            ? "小说文档"
                            : "音频素材"}
                    </CardDescription>
                  </CardHeader>
                </Card>
              </Button>
            );
          })}
          {loading &&
            !items.length &&
            Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-40 w-full" />
            ))}
        </div>
        {!loading && !error && !filtered.length && (
          <ContentState
            icon={FolderOpen}
            title={query ? "没有匹配的素材" : "当前项目暂无此类素材"}
            description={
              query
                ? "换个关键词，或清除搜索查看全部素材。"
                : "上传素材后，即可添加到画布。"
            }
          />
        )}
        <PageSizeSelect
          value={pageSize}
          label="项目素材每页数量"
          onChange={(size) => {
            setLoading(true);
            setHasMore(false);
            setItems([]);
            setPageSize(size);
          }}
          disabled={loading}
        />
        {hasMore && (
          <Button
            variant="ghost"
            disabled={loading}
            onClick={() => void more()}
          >
            {loading && <Spinner data-icon="inline-start" />}加载更多
          </Button>
        )}
      </div>
    </>
  );
}
