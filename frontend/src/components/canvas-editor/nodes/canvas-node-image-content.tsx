import type React from "react";
import { useSyncExternalStore } from "react";
import {
  ChevronRight,
  Copy,
  Download,
  Plus,
  RefreshCw,
  Star,
  Trash2,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PreviewImage } from "@/components/canvas/runtime/components/media/preview-image";
import { GenerationResultEmpty } from "@/components/canvas/runtime/components/generation/workspace/generation-result-empty";
import { GenerationPlaceholder } from "@/components/generation/generation-placeholder";
import { pickImageSource } from "@/components/canvas/runtime/lib/media/image-thumbnail";
import { formatBytes } from "@/components/canvas/runtime/lib/media/image-utils";
import {
  getImagePreviewRevision,
  previewUrlFor,
  subscribeImagePreviews,
} from "@/components/canvas/runtime/lib/media/image-storage";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import { canvasThemes } from "../runtime/lib/theme.ts";
import type { CanvasNodeData, CanvasNodeImage } from "../types/canvas.ts";
import {
  BatchFrame,
  NODE_SELECTION_BLUE,
  type NodeContentRendererProps,
} from "./canvas-node-batch-frame.tsx";

export function ImageContent({
  node,
  batchExpanded,
  scale,
  onToggleBatch,
  onSetBatchPrimary,
  onDuplicateBatchImage,
  onDownloadBatchImage,
  onRetryBatchImage,
  onDeleteBatchImage,
  onViewBatchImage,
}: {
  node: CanvasNodeData;
  batchExpanded: boolean;
  scale: number;
  onToggleBatch?: () => void;
  onSetBatchPrimary?: (imageId: string) => void;
  onDuplicateBatchImage?: (imageId: string) => void;
  onDownloadBatchImage?: (imageId: string) => void;
  onRetryBatchImage?: (imageId: string) => void;
  onDeleteBatchImage?: (imageId: string) => void;
  onViewBatchImage?: (imageId: string) => void;
}) {
  useSyncExternalStore(
    subscribeImagePreviews,
    getImagePreviewRevision,
    () => 0,
  );
  const previewOnly = useCanvasPreviewOnly();
  const images = node.metadata?.images || [];
  const batchCount = images.length;
  const isBatchRoot = batchCount > 1;
  const primaryImageId = node.metadata?.primaryImageId || images[0]?.id;
  const primaryImage = images.find((image) => image.id === primaryImageId);
  const primaryContent = primaryImage?.content || node.metadata?.content;
  const primaryPreviewUrl = previewUrlFor(
    primaryImage?.storageKey || node.metadata?.storageKey,
  );
  const primarySource = primaryContent
    ? pickImageSource({
        previewUrl: primaryPreviewUrl,
        originalUrl: primaryContent,
        naturalWidth: primaryImage?.naturalWidth || node.metadata?.naturalWidth,
        naturalHeight:
          primaryImage?.naturalHeight || node.metadata?.naturalHeight,
        renderedWidth: node.width,
        renderedHeight: node.height,
        scale,
      })
    : undefined;

  if (
    isBatchRoot &&
    node.documentData?.fileReferences?.some((ref) => ref.purpose === "CONTENT")
  ) {
    const groups = new Map<string, typeof images>();
    for (const image of images) {
      const groupID = image.id.startsWith("result/")
        ? image.id.split("/")[1]
        : "previous";
      const group = groups.get(groupID);
      if (group) group.push(image);
      else groups.set(groupID, [image]);
    }
    return (
      <div className="relative size-full">
        <PreviewImage
          src={primarySource}
          alt={node.title}
          draggable={false}
          className="size-full rounded-[inherit] object-contain"
        />
        <Popover>
          <PopoverTrigger asChild>
            <Button
              size="sm"
              variant="secondary"
              className="absolute top-2 right-2"
              aria-label={`查看 ${batchCount} 个结果`}
            >
              {batchCount}
              <ChevronRight />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            side="top"
            className="grid max-h-72 w-72 gap-3 overflow-auto"
            aria-label="生成结果"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            onPointerDown={(e) => e.stopPropagation()}
          >
            {Array.from(groups, ([groupID, items]) => (
              <div
                key={groupID}
                role="group"
                aria-label={`同次生成的 ${items.length} 张图片`}
                className="grid grid-cols-2 gap-2 border-t pt-2 first:border-0 first:pt-0"
              >
                {items.map((item) => {
                  const index = images.indexOf(item);
                  return (
                    <div key={item.id} className="relative">
                      <Button
                        variant="ghost"
                        className="h-auto w-full overflow-hidden p-0"
                        aria-label={`${previewOnly ? "预览" : "使用"}结果 ${index + 1}`}
                        aria-pressed={
                          previewOnly ? undefined : primaryImageId === item.id
                        }
                        disabled={!item.content}
                        onClick={() =>
                          previewOnly
                            ? onViewBatchImage?.(item.id)
                            : onSetBatchPrimary?.(item.id)
                        }
                      >
                        <PreviewImage
                          src={item.content}
                          alt={`结果 ${index + 1}`}
                          className="aspect-video w-full object-cover"
                        />
                      </Button>
                      {!previewOnly && (
                        <div className="flex justify-end gap-1">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`添加结果 ${index + 1} 到画布`}
                            onClick={() => onDuplicateBatchImage?.(item.id)}
                          >
                            <Plus />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`下载结果 ${index + 1}`}
                            onClick={() => onDownloadBatchImage?.(item.id)}
                          >
                            <Download />
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </PopoverContent>
        </Popover>
      </div>
    );
  }
  return (
    <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
      {batchExpanded
        ? images
            .filter((image) => image.id !== primaryImageId)
            .map((image, index) => (
              <ExpandedImageCard
                key={image.id}
                node={node}
                image={image}
                index={index}
                scale={scale}
                onView={() => onViewBatchImage?.(image.id)}
                onSetPrimary={() => onSetBatchPrimary?.(image.id)}
                onDuplicate={() => onDuplicateBatchImage?.(image.id)}
                onDownload={() => onDownloadBatchImage?.(image.id)}
                onRetry={() => onRetryBatchImage?.(image.id)}
                onDelete={() => onDeleteBatchImage?.(image.id)}
              />
            ))
        : null}
      <div className="h-full w-full overflow-hidden rounded-[inherit]">
        {primaryContent ? (
          <PreviewImage
            src={primarySource}
            alt={node.title}
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            className="pointer-events-none block h-full w-full object-contain select-none"
          />
        ) : (
          <ImageSlotStatus image={primaryImage} />
        )}
      </div>
      {!previewOnly && primaryImage?.status === "error" ? (
        <BatchImageFailureActions
          placement="left"
          onRetry={() => onRetryBatchImage?.(primaryImage.id)}
          onDelete={() => onDeleteBatchImage?.(primaryImage.id)}
        />
      ) : null}
      {!previewOnly && primaryImage?.content ? (
        <Button
          variant="outline"
          type="button"
          className="pointer-events-none absolute top-2.5 left-2.5 z-30 flex h-8 items-center gap-1 border px-2 opacity-0 backdrop-blur-md transition group-hover/node:pointer-events-auto group-hover/node:opacity-100 hover:scale-[1.02]"
          title={"下载"}
          onClick={(event) => (
            event.stopPropagation(),
            onDownloadBatchImage?.(primaryImage.id)
          )}
        >
          <Download />
          {"下载"}
        </Button>
      ) : null}
      {isBatchRoot ? (
        <Button
          variant="outline"
          type="button"
          className="absolute top-2.5 right-2.5 z-30 flex h-8 items-center justify-center gap-1.5 border px-3 backdrop-blur-md transition hover:scale-[1.02]"
          aria-label={batchExpanded ? "图片组已展开" : "图片组已收起"}
          onClick={(event) => {
            event.stopPropagation();
            onToggleBatch?.();
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="leading-none">{`${batchCount} 张`}</span>
          <ChevronRight
            className={cn(
              "size-3.5 opacity-80 transition-transform",
              batchExpanded ? "rotate-90" : "",
            )}
          />
        </Button>
      ) : null}
    </BatchFrame>
  );
}

function ExpandedImageCard({
  node,
  image,
  index,
  scale,
  onView,
  onSetPrimary,
  onDuplicate,
  onDownload,
  onRetry,
  onDelete,
}: {
  node: CanvasNodeData;
  image: CanvasNodeImage;
  index: number;
  scale: number;
  onView: () => void;
  onSetPrimary: () => void;
  onDuplicate: () => void;
  onDownload: () => void;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  useSyncExternalStore(
    subscribeImagePreviews,
    getImagePreviewRevision,
    () => 0,
  );
  const previewOnly = useCanvasPreviewOnly();
  const count = node.metadata?.images?.length || 0;
  const columns = Math.min(count, 4);
  const rows = Math.ceil(count / columns);
  const rootSlot = (rows - 1) * columns;
  const slot = index >= rootSlot ? index + 1 : index;
  const column = slot % columns;
  const row = Math.floor(slot / columns);
  const x = column * (node.width + 18);
  const y = (row - rows + 1) * (node.height + 18);
  const source = image.content
    ? pickImageSource({
        previewUrl: previewUrlFor(image.storageKey),
        originalUrl: image.content,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        renderedWidth: node.width,
        renderedHeight: node.height,
        scale,
      })
    : undefined;

  return (
    <div
      className={cn(
        "absolute z-20 overflow-hidden rounded-xl",
        image.content
          ? ""
          : "border shadow-[0_18px_50px_var(--canvas-shadow-strong)]",
      )}
      style={
        {
          left: x,
          top: y,
          width: node.width,
          height: node.height,
          background: "transparent",
          borderColor: theme.node.stroke,
          "--batch-from-x": `${-x}px`,
          "--batch-from-y": `${-y}px`,
          "--batch-from-rotate": `${4 + index * 2}deg`,
          animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
        } as React.CSSProperties
      }
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        if (
          !image.content ||
          (event.target instanceof Element && event.target.closest("button"))
        )
          return;
        event.stopPropagation();
        onView();
      }}
    >
      {image.content ? (
        <PreviewImage
          src={source}
          alt={node.title}
          draggable={false}
          className="pointer-events-none h-full w-full object-contain select-none"
        />
      ) : (
        <ImageSlotStatus image={image} />
      )}
      {!previewOnly && image.content ? (
        <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/node:pointer-events-auto group-hover/node:opacity-100">
          <Button
            variant="outline"
            type="button"
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 border px-1.5 backdrop-blur-md transition hover:scale-[1.02]"
            title={"下载"}
            onClick={(event) => (event.stopPropagation(), onDownload())}
          >
            <Download className="shrink-0" />
            <span className="truncate">{"下载"}</span>
          </Button>
          <Button
            variant="outline"
            type="button"
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 border px-1.5 backdrop-blur-md transition hover:scale-[1.02]"
            title={"创建副本"}
            onClick={(event) => (event.stopPropagation(), onDuplicate())}
          >
            <Copy className="shrink-0" />
            <span className="truncate">{"创建副本"}</span>
          </Button>
          <Button
            variant="outline"
            type="button"
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 border px-1.5 backdrop-blur-md transition hover:scale-[1.02]"
            title={"设为主图"}
            onClick={(event) => (event.stopPropagation(), onSetPrimary())}
          >
            <Star className="shrink-0" style={{ color: NODE_SELECTION_BLUE }} />
            <span className="truncate">{"设为主图"}</span>
          </Button>
        </div>
      ) : null}
      {!previewOnly && image.status === "error" ? (
        <BatchImageFailureActions
          placement="right"
          onRetry={onRetry}
          onDelete={onDelete}
        />
      ) : null}
    </div>
  );
}

function BatchImageFailureActions({
  placement,
  onRetry,
  onDelete,
}: {
  placement: "left" | "right";
  onRetry: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={cn(
        "absolute top-3 z-30 flex items-center gap-1.5",
        placement === "left" ? "left-3" : "right-3",
      )}
    >
      <Button
        variant="outline"
        type="button"
        className="flex h-8 items-center gap-1.5 border px-2.5 transition hover:scale-[1.02]"
        onClick={(event) => (event.stopPropagation(), onRetry())}
      >
        <RefreshCw />
        {"重试"}
      </Button>
      <Button
        variant="destructive"
        size="icon-sm"
        type="button"
        className="grid size-8 place-items-center border transition hover:scale-[1.02]"
        onClick={(event) => (event.stopPropagation(), onDelete())}
        aria-label={"删除"}
        title={"删除"}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

function ImageSlotStatus({ image }: { image?: CanvasNodeImage }) {
  if (image?.status === "error") return <GenerationResultEmpty kind="image" />;
  return <GenerationPlaceholder />;
}

export function ImageInfoBar({ node }: { node: CanvasNodeData }) {
  const width = Math.round(node.metadata?.naturalWidth || node.width);
  const height = Math.round(node.metadata?.naturalHeight || node.height);
  const size = formatBytes(node.metadata?.bytes || 0);
  return (
    <div className="pointer-events-none absolute right-3 bottom-3 z-40 max-w-canvas-dialog">
      <span className="bg-media-backdrop/55 text-media-foreground max-w-full truncate rounded-md px-2 py-1 text-xs leading-none font-medium backdrop-blur-sm">
        {width} x {height}
        {size ? ` · ${size}` : ""}
      </span>
    </div>
  );
}

export function ImageNodeContent(
  props: NodeContentRendererProps & { emptyFallback: React.ReactNode },
) {
  if (!props.node.metadata?.content && !props.isBatchRoot) {
    return props.emptyFallback;
  }

  return (
    <ImageContent
      node={props.node}
      batchExpanded={props.batchExpanded}
      scale={props.scale}
      onToggleBatch={props.onToggleBatch}
      onSetBatchPrimary={props.onSetBatchPrimary}
      onDuplicateBatchImage={props.onDuplicateBatchImage}
      onDownloadBatchImage={props.onDownloadBatchImage}
      onRetryBatchImage={props.onRetryBatchImage}
      onDeleteBatchImage={props.onDeleteBatchImage}
      onViewBatchImage={props.onViewBatchImage}
    />
  );
}
