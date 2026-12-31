"use client";
import { Typeset } from "@/components/ui/typeset";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { listMediaLibrary } from "@/api/media";
import { mediaError } from "@/components/media/library";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { RequestError, type RequestContext } from "@/lib/request";
import { Button } from "@/components/ui/button";
import {
  directorProjectQuery,
  requireDirectorProjectPage,
} from "@/components/canvas/director/director-project-media-contract";
import { DirectorProjectAssetPreview } from "./director-asset-preview.tsx";

export type DirectorAssetObjectKind =
  "actor" | "model" | "billboard" | "panorama";
export type DirectorProjectAssetsProps = {
  projectID: string;
  context: RequestContext;
  previewsVisible: boolean;
  kind: "model" | "image";
  objectKind: DirectorAssetObjectKind;
  search: string;
  disabled?: boolean;
  beginSelection: (
    kind: "model" | "image",
    objectKind: DirectorAssetObjectKind,
    controller: AbortController,
  ) => (asset: API.AssetSummary) => void;
};
export function DirectorProjectAssets(props: DirectorProjectAssetsProps) {
  return (
    <ProjectAssets
      key={`${props.projectID}/${props.kind}/${props.search}`}
      {...props}
    />
  );
}
function assetError(cause: unknown, fallback: string) {
  if (cause instanceof RequestError) {
    if (cause.code === "request_unconfirmed")
      return "素材读取超时或连接中断，请重试";
    return mediaError(cause);
  }
  return cause instanceof Error ? cause.message : fallback;
}
function ProjectAssets({
  projectID,
  context,
  previewsVisible,
  kind,
  objectKind,
  search,
  disabled,
  beginSelection,
}: DirectorProjectAssetsProps) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [items, setItems] = useState<API.AssetSummary[]>([]),
    [page, setPage] = useState(0),
    [hasMore, setHasMore] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0),
    [selecting, setSelecting] = useState(false);
  const active = useRef<AbortController | null>(null),
    busy = useRef(false);
  const action = useRef<AbortController | null>(null);
  const latest = useRef({ disabled, objectKind });
  useLayoutEffect(() => {
    latest.current = { disabled, objectKind };
  }, [disabled, objectKind]);
  useLayoutEffect(
    () => () => {
      const pending = action.current;
      action.current = null;
      pending?.abort();
    },
    [],
  );
  const load = useCallback(
    async (index: number, signal: AbortSignal) => {
      if (signal.aborted) return;
      const result = requireDirectorProjectPage(
        await listMediaLibrary(
          directorProjectQuery(projectID, kind, search, index, pageSize),
          { signal },
        ),
        projectID,
        kind,
        index,
        undefined,
        pageSize,
      );
      if (signal.aborted) return;
      setItems((previous) =>
        index === 1
          ? result.items
          : [
              ...previous,
              ...result.items.filter(
                (item) => !previous.some((old) => old.id === item.id),
              ),
            ],
      );
      setPage(index);
      setHasMore(result.hasMore);
      setError("");
    },
    [projectID, kind, search, pageSize],
  );
  useEffect(() => {
    if (!context.isCurrent()) return;
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    active.current = controller;
    busy.current = true;
    const timer = setTimeout(
      () => {
        void load(1, signal)
          .catch((cause) => {
            if (isCurrent()) setError(assetError(cause, "素材读取失败"));
          })
          .finally(() => {
            if (isCurrent()) {
              busy.current = false;
              setLoading(false);
            }
          });
      },
      search ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
      active.current?.abort();
    };
  }, [context, load, retry, search]);
  async function more() {
    if (busy.current || !context.isCurrent()) return;
    busy.current = true;
    setLoading(true);
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    active.current = controller;
    try {
      await load(page + 1, signal);
    } catch (cause) {
      if (isCurrent()) setError(assetError(cause, "素材读取失败"));
    } finally {
      if (isCurrent()) {
        busy.current = false;
        setLoading(false);
      }
    }
  }
  async function select(asset: API.AssetSummary) {
    if (action.current || disabled || !context.isCurrent()) return;
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    function finish() {
      signal.removeEventListener("abort", finish);
      controller.abort();
      if (action.current === controller) {
        action.current = null;
        setSelecting(false);
      }
    }
    action.current = controller;
    signal.addEventListener("abort", finish, { once: true });
    setSelecting(true);
    setError("");
    try {
      const place = beginSelection(kind, objectKind, controller);
      if (!isCurrent()) return;
      if (!asset.id || asset.revision == null)
        throw new RequestError("invalid_receipt");
      const { asset: verified } = await readProjectMediaPreview(
        projectID,
        asset.id,
        signal,
        { expected: { kind, revision: asset.revision } },
      );
      if (!isCurrent()) return;
      if (latest.current.disabled || latest.current.objectKind !== objectKind)
        throw new Error("素材或编辑权限已变化，请重新选择");
      place(verified);
    } catch (cause) {
      if (isCurrent())
        setError(
          cause instanceof RequestError && cause.code === "invalid_receipt"
            ? "素材或编辑权限已变化，请重新选择"
            : assetError(cause, "素材无法放置"),
        );
    } finally {
      finish();
    }
  }
  return (
    <section aria-label="当前项目素材">
      <Typeset as="h4">
        我的{" "}
        <Typeset as="span" className="text-muted-foreground">
          · 当前项目
        </Typeset>
      </Typeset>
      {loading && items.length === 0 && (
        <Typeset role="status">正在加载素材…</Typeset>
      )}
      {!loading && !error && items.length === 0 && (
        <Typeset className="director-library-empty">
          {search
            ? "没有匹配的素材"
            : kind === "model"
              ? "暂无模型，可导入本地模型或从项目选择。"
              : "暂无背景图片，可从项目或画布选择。"}
        </Typeset>
      )}
      <div className="director-library-grid">
        {items.map((asset) => (
          <div key={asset.id} className="director-library-card">
            {previewsVisible && (
              <DirectorProjectAssetPreview
                key={`${projectID}/${asset.id}/${asset.revision}`}
                projectID={projectID}
                context={context}
                asset={asset}
              />
            )}
            <Button
              className="director-library-card-label"
              variant="ghost"
              disabled={disabled || selecting}
              onClick={() => void select(asset)}
            >
              <span>{asset.file_name || "未命名素材"}</span>
              <Typeset as="small">
                {kind === "model" ? "3D 模型" : "图片"}
              </Typeset>
            </Button>
          </div>
        ))}
      </div>
      {error && (
        <Alert role="alert">
          <AlertDescription>
            <Typeset>{error}</Typeset>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (!context.isCurrent()) return;
                setError("");
                setLoading(true);
                setRetry((v) => v + 1);
              }}
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <PageSizeSelect
        label="导演台素材每页数量"
        value={pageSize}
        disabled={disabled || selecting || loading}
        onChange={(size) => {
          if (!context.isCurrent()) return;
          setPageSize(size);
          setLoading(true);
          setHasMore(false);
          setItems([]);
        }}
      />
      {hasMore && !error && (
        <Button
          size="sm"
          variant="ghost"
          disabled={loading}
          onClick={() => void more()}
        >
          {loading ? "正在加载…" : "加载更多"}
        </Button>
      )}
    </section>
  );
}
