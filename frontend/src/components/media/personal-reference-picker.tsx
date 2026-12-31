"use client";
import { Typeset } from "@/components/ui/typeset";
import { usePersonalReferenceScope } from "./reference-scope";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import Image from "next/image";
import { useEffect, useState } from "react";
import { FileText, ImageIcon, Search, Upload, Video } from "lucide-react";
import { listMediaLibrary, previewLibraryMediaAsset } from "@/api/media";
import { requireLibraryPage, mediaError, type LibraryItem } from "./library";
import { UploadDialog } from "./upload-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import { TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import { ContentState } from "@/components/layout/content-state";
import { isProjectID } from "@/components/projects/project";

export type ReferenceOwner = { actorId: string; scopeId: string };
export type PersonalReferenceItem = LibraryItem & {
  asset_id: string;
  media: API.LibraryAssetSummary & { id: string; revision: number };
};
export function isPersonalReferenceItem(
  item: LibraryItem,
): item is PersonalReferenceItem {
  return (
    item.catalog_state === "active" &&
    isProjectID(item.id) &&
    Number.isSafeInteger(item.revision) &&
    item.revision > 0 &&
    isProjectID(item.asset_id) &&
    item.media?.id === item.asset_id &&
    item.media.kind === item.kind &&
    Number.isSafeInteger(item.media.revision) &&
    item.media.revision! > 0 &&
    ["image", "video", "document", "audio", "model"].includes(item.kind)
  );
}

/** Both IDs are explicit: library item IDs and media IDs are not interchangeable. */
export function PersonalMediaPreview({
  itemID,
  assetID,
  kind = "image",
  title = "参考素材",
  large = false,
}: {
  itemID: string;
  assetID?: string;
  kind?: string;
  title?: string;
  large?: boolean;
}) {
  return (
    <PersonalPreview
      key={`${itemID}/${assetID}/${kind}/${large}`}
      {...{ itemID, assetID, kind, title, large }}
    />
  );
}
function PersonalPreview({
  itemID,
  assetID,
  kind,
  title,
  large,
}: Required<Omit<Parameters<typeof PersonalMediaPreview>[0], "assetID">> & {
  assetID?: string;
}) {
  const personalSourceScope = usePersonalReferenceScope();
  const [url, setURL] = useState("");
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!["image", "video"].includes(kind)) return;
    const c = new AbortController();
    previewLibraryMediaAsset(
      { item_id: itemID, scope: "personal" },
      { signal: c.signal, personalSourceScope },
    )
      .then((r) => {
        if (
          !r.asset ||
          (assetID && r.asset.id !== assetID) ||
          !r.url ||
          !/^https?:\/\//.test(r.url) ||
          !Number.isFinite(Date.parse(r.expires_at ?? "")) ||
          Date.parse(r.expires_at!) <= Date.now()
        )
          throw new Error("预览回执无效");
        if (!c.signal.aborted) setURL(r.url);
      })
      .catch(() => {
        if (!c.signal.aborted) setFailed(true);
      });
    return () => c.abort();
  }, [itemID, assetID, kind, retry, personalSourceScope]);
  const Icon =
    kind === "video" ? Video : kind === "document" ? FileText : ImageIcon;
  if (failed)
    return (
      <div className="flex size-full items-center justify-center gap-1 text-xs text-muted-foreground">
        <Icon className="size-4" />
        <Typeset as="span">预览不可用</Typeset>
        {large && (
          <Button
            variant="ghost"
            onClick={() => {
              setFailed(false);
              setURL("");
              setRetry((n) => n + 1);
            }}
          >
            重试
          </Button>
        )}
      </div>
    );
  if (!url)
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
        <Icon className="size-6" />
        <span>
          {["image", "video"].includes(kind) ? "正在读取预览…" : title}
        </span>
      </div>
    );
  return kind === "video" ? (
    <video
      src={url}
      aria-label={title}
      controls={large}
      playsInline
      preload="metadata"
      className="size-full object-contain"
      onError={() => setFailed(true)}
    />
  ) : (
    <Image
      src={url}
      alt={title}
      fill
      unoptimized
      sizes={large ? "80vw" : "240px"}
      className={large ? "object-contain" : "object-cover"}
      onError={() => setFailed(true)}
    />
  );
}

const kindLabels: Record<string, string> = {
  image: "图片",
  video: "视频",
  document: "小说 / 文档",
  audio: "音频",
  model: "3D",
};
export function PersonalLibraryPicker(props: {
  owner: ReferenceOwner;
  allowedKinds?: readonly string[];
  copyTarget?: string;
  maxSelection?: number;
  onSelect: (items: PersonalReferenceItem[]) => void | Promise<void>;
  onClose: () => void;
}) {
  return (
    <PersonalPicker
      key={`${props.owner.actorId}/${props.owner.scopeId}`}
      {...props}
    />
  );
}
function PersonalPicker({
  owner,
  allowedKinds = ["image", "video", "document"],
  maxSelection = 30,
  copyTarget,
  onSelect,
  onClose,
}: Parameters<typeof PersonalLibraryPicker>[0]) {
  const personalSourceScope = usePersonalReferenceScope();
  const [kind, setKind] = useState(allowedKinds[0]!);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState<PersonalReferenceItem[]>([]);
  const [upload, setUpload] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    key: string;
    items: LibraryItem[];
    total: number;
    error: string;
  }>();
  const key = `${owner.actorId}/${owner.scopeId}/${kind}/${filter}/${search}/${pageSize}/${page}/${revision}`;
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void listMediaLibrary(
        {
          scope: "personal",
          kind,
          search: search || undefined,
          favorite_only: filter === "favorite" || undefined,
          resolutions:
            filter === "hd" && kind === "image" ? "2048,4096,8192" : undefined,
          catalog_state: "active",
          order: "updated_desc",
          page,
          page_size: pageSize,
        },
        { signal: controller.signal, personalSourceScope },
      )
        .then((r) => {
          const p = requireLibraryPage(r, owner.actorId);
          if (!controller.signal.aborted)
            setResult({ key, items: p.items, total: p.total, error: "" });
        })
        .catch((e) => {
          if (!controller.signal.aborted)
            setResult({ key, items: [], total: 0, error: mediaError(e) });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    owner.actorId,
    owner.scopeId,
    personalSourceScope,
    kind,
    search,
    filter,
    page,
    revision,
    key,
    pageSize,
  ]);
  const ready = result?.key === key;
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !confirming) onClose();
        }}
      >
        <DialogContent
          className="personal-reference-dialog flex min-h-0 w-[calc(100dvw-32px)] min-w-0 flex-col sm:max-w-4xl"
          showCloseButton={!confirming}
        >
          <DialogHeader>
            <DialogTitle>
              {copyTarget ? "从个人空间复制" : "资产选取"}
            </DialogTitle>
            {personalSourceScope && (
              <DialogDescription>
                {copyTarget
                  ? "副本将保存到“" +
                    copyTarget +
                    "”，团队成员均可查看。个人原件保留。"
                  : "使用这些个人素材时会复制到当前团队，团队成员可查看副本。"}
              </DialogDescription>
            )}
          </DialogHeader>
          <Tabs
            value={kind}
            onValueChange={(value) => {
              setKind(value);
              setFilter("all");
              setPage(1);
            }}
          >
            <TabsList className="max-w-full flex-wrap group-data-horizontal/tabs:h-auto">
              {allowedKinds.map((k) => (
                <TabsTrigger key={k} value={k}>
                  {kindLabels[k] ?? k}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={filter === "all" ? "secondary" : "ghost"}
              onClick={() => {
                setFilter("all");
                setPage(1);
              }}
            >
              所有{kindLabels[kind]}
            </Button>
            {kind === "image" && (
              <Button
                variant={filter === "hd" ? "secondary" : "ghost"}
                onClick={() => {
                  setFilter("hd");
                  setPage(1);
                }}
              >
                超清
              </Button>
            )}
            <Button
              variant={filter === "favorite" ? "secondary" : "ghost"}
              onClick={() => {
                setFilter("favorite");
                setPage(1);
              }}
            >
              收藏
            </Button>
            {!personalSourceScope && (
              <Button
                className="ml-auto"
                variant="outline"
                onClick={() => setUpload(true)}
              >
                <Upload />
                从设备上传
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Search aria-hidden="true" className="size-4" />
            <Input
              aria-label="搜索参考素材"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="personal-reference-content min-h-0 flex-1 overflow-y-auto">
            {!ready ? (
              <ContentState state="loading" title="正在读取素材" />
            ) : result.error ? (
              <ContentState
                state="error"
                title={result.error}
                actions={
                  <Button onClick={() => setRevision((n) => n + 1)}>
                    重试
                  </Button>
                }
              />
            ) : !result.items.length ? (
              <ContentState title="没有符合条件的素材" />
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {result.items.filter(isPersonalReferenceItem).map((item) => {
                  const checked = selection.some((i) => i.id === item.id);
                  return (
                    <FieldLabel
                      key={item.id}
                      className="relative flex w-full min-w-0 cursor-pointer flex-col gap-2 rounded-xl border p-2 has-[[data-state=checked]]:border-primary"
                    >
                      <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-muted">
                        <PersonalMediaPreview
                          itemID={item.id}
                          assetID={item.asset_id}
                          title={item.title}
                          kind={item.kind}
                        />
                      </div>
                      <Typeset
                        as="span"
                        variant="body"
                        className="w-full truncate"
                      >
                        {item.title}
                      </Typeset>
                      <Checkbox
                        aria-label={`选择 · ${item.title}`}
                        checked={checked}
                        disabled={!checked && selection.length >= maxSelection}
                        className="absolute top-3 left-3"
                        onCheckedChange={(value) =>
                          setSelection((items) =>
                            value === true
                              ? [...items.filter((i) => i.id !== item.id), item]
                              : items.filter((i) => i.id !== item.id),
                          )
                        }
                      />
                    </FieldLabel>
                  );
                })}
              </div>
            )}
          </div>
          {error && <FeedbackToast message={error} />}
          <div className="flex items-center justify-between text-sm">
            <PageSizeSelect
              label="参考素材每页数量"
              value={pageSize}
              disabled={confirming}
              onChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
            <Button
              variant="ghost"
              disabled={page === 1 || !ready}
              onClick={() => setPage((p) => p - 1)}
            >
              上一页
            </Button>
            <Typeset as="span">第{page}页</Typeset>
            <Button
              variant="ghost"
              disabled={!ready || page * pageSize >= (result?.total ?? 0)}
              onClick={() => setPage((p) => p + 1)}
            >
              下一页
            </Button>
          </div>
          <DialogFooter>
            <Typeset
              as="span"
              variant="muted"
              role="status"
              className="mr-auto"
            >
              已选 {selection.length} 项，最多 {maxSelection} 项
            </Typeset>
            <Button variant="secondary" disabled={confirming} onClick={onClose}>
              取消
            </Button>
            <Button
              disabled={!selection.length || confirming}
              onClick={async () => {
                setConfirming(true);
                setError("");
                try {
                  await onSelect(selection);
                  onClose();
                } catch (e) {
                  setError(mediaError(e));
                } finally {
                  setConfirming(false);
                }
              }}
            >
              {copyTarget ? (confirming ? "正在复制…" : "复制到团队") : "确认"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {upload && (
        <UploadDialog
          acceptedExtensions={allowedKinds.flatMap((k) =>
            k === "image"
              ? ["png", "jpg", "jpeg", "webp"]
              : k === "video"
                ? ["mp4", "mov", "webm"]
                : k === "document"
                  ? ["txt", "docx", "md"]
                  : [],
          )}
          onClose={() => setUpload(false)}
          onUploaded={(asset) => {
            if (!asset || !allowedKinds.includes(asset.kind ?? ""))
              throw new Error("文件类型不符合本次参考要求。");
            setKind(asset.kind!);
            setFilter("all");
            setSearch(asset.file_name ?? "");
            setPage(1);
            setRevision((n) => n + 1);
            setUpload(false);
          }}
        />
      )}
    </>
  );
}
