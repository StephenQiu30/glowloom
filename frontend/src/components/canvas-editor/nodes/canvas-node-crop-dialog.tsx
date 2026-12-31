import { Typeset } from "@/components/ui/typeset";
import { PreviewImage } from "@/components/canvas/runtime/components/media/preview-image";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Check, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useState } from "react";
import ReactCrop, { type PercentCrop } from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";

import { useImageEditorViewport } from "../hooks/use-image-editor-viewport.ts";

import type { ImageCropRect } from "../lib/canvas-image-data.ts";

const minCropFraction = 0.06;
const defaultCrop = { x: 0.12, y: 0.12, width: 0.76, height: 0.76 };
export function CanvasNodeCropDialog({
  dataUrl,
  image,
  open,
  onClose,
  onConfirm,
  pending,
  awaitingSave,
}: {
  dataUrl: string;
  image: { width: number; height: number };
  open: boolean;
  onClose: () => void;
  pending?: boolean;
  awaitingSave?: boolean;
  onConfirm: (crop: ImageCropRect) => void;
}) {
  const [crop, setCrop] = useState<ImageCropRect>(defaultCrop);
  const [ratioPreset, setRatioPreset] = useState("free");
  const [fixedRatio, setFixedRatio] = useState<number | null>(null);
  const {
    stageRef: editorStageRef,
    viewportRef: editorViewportRef,
    panHandlers: editorPanHandlers,
    scrollClassName: editorScrollClassName,
    isPanning: editorIsPanning,
    spacePressed: editorSpacePressed,
    contentStyle: editorContentStyle,
    stageStyle: editorStageStyle,
    zoomOut: editorZoomOut,
    canZoomOut: editorCanZoomOut,
    resetZoom: editorResetZoom,
    zoom: editorZoom,
    zoomIn: editorZoomIn,
    canZoomIn: editorCanZoomIn,
  } = useImageEditorViewport(image, open);
  const aspect = resolveRatio(ratioPreset, image, fixedRatio);
  const cropSize = image
    ? {
        width: Math.max(1, Math.round(crop.width * image.width)),
        height: Math.max(1, Math.round(crop.height * image.height)),
      }
    : null;

  useEffect(() => {
    if (open) {
      // 选中的节点或编辑弹窗改变时重置本地草稿，避免沿用上一张素材的输入。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCrop(defaultCrop);
      setRatioPreset("free");
      setFixedRatio(null);
    }
  }, [dataUrl, open]);

  return (
    <Dialog
      open={open && Boolean(dataUrl)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="dialog-image-editor max-h-dialog w-full overflow-y-auto"
        data-canvas-shortcuts-ignore
      >
        <DialogHeader>
          <DialogTitle>{"裁剪图片"}</DialogTitle>
          <DialogDescription className="sr-only">
            调整裁剪范围，确认后应用到当前图片节点。
          </DialogDescription>
        </DialogHeader>
        <div>
          <div className="flex flex-col gap-4">
            <div
              ref={editorViewportRef}
              {...editorPanHandlers}
              className={cn(
                "bg-media-backdrop/5 relative h-media-editor min-h-0 rounded-lg",
                editorScrollClassName,
                editorIsPanning
                  ? "cursor-grabbing"
                  : editorSpacePressed && "cursor-grab",
              )}
            >
              <div className="relative" style={editorContentStyle}>
                <div
                  ref={editorStageRef}
                  className="bg-media-backdrop absolute isolate [transform:translateZ(0)] overflow-hidden rounded-lg [contain:layout_paint] select-none [backface-visibility:hidden]"
                  style={editorStageStyle}
                >
                  <ReactCrop
                    className="size-full"
                    crop={toPercentCrop(crop)}
                    aspect={aspect ?? undefined}
                    minWidth={editorStageStyle.width * minCropFraction}
                    minHeight={editorStageStyle.height * minCropFraction}
                    disabled={editorIsPanning || editorSpacePressed}
                    keepSelection
                    ruleOfThirds
                    ariaLabels={cropLabels}
                    onChange={(_, selection) => {
                      const next = fromPercentCrop(selection);
                      if (next.width > 0 && next.height > 0) setCrop(next);
                    }}
                  >
                    <PreviewImage
                      src={dataUrl}
                      alt=""
                      style={{
                        width: editorStageStyle.width,
                        height: editorStageStyle.height,
                      }}
                      className="block object-contain"
                      draggable={false}
                    />
                  </ReactCrop>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label={"缩小"}
                    onClick={editorZoomOut}
                    type={"button"}
                    variant={"ghost"}
                    size="icon"
                    disabled={!editorCanZoomOut}
                  >
                    {<ZoomOut data-icon="inline-start" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">{"缩小"}</TooltipContent>
              </Tooltip>
              <Button
                variant="ghost"
                type="button"
                className="min-w-14 tabular-nums opacity-70"
                onClick={editorResetZoom}
              >
                {Math.round(editorZoom * 100)}%
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label={"放大"}
                    onClick={editorZoomIn}
                    type={"button"}
                    variant={"ghost"}
                    size="icon"
                    disabled={!editorCanZoomIn}
                  >
                    {<ZoomIn data-icon="inline-start" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">{"放大"}</TooltipContent>
              </Tooltip>
              <Typeset as="span" className="ml-2 text-xs opacity-55">
                {"滚轮缩放 · 中键或空格+左键拖动画面"}
              </Typeset>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2">
              <div className="flex flex-wrap items-center gap-3 text-sm opacity-80">
                <span>{`裁剪尺寸 ${cropSize ? `${cropSize.width} x ${cropSize.height}` : "未知"}`}</span>
                <span>{`比例 ${cropSize ? formatRatio(cropSize.width, cropSize.height) : "未知"}`}</span>
                {image ? (
                  <span>{`原图 ${image.width} x ${image.height}`}</span>
                ) : null}
              </div>
              <ToggleGroup
                type="single"
                variant="outline"
                className="w-full flex-wrap"
                aria-label="裁剪比例"
                value={String(ratioPreset)}
                size="sm"
                onValueChange={(value) => {
                  if (value)
                    ((value) => {
                      const preset = String(value);
                      setRatioPreset(preset);
                      const currentRatio = image
                        ? (crop.width * image.width) /
                          Math.max(1, crop.height * image.height)
                        : null;
                      const nextFixedRatio =
                        preset === "fixed" ? currentRatio : null;
                      setFixedRatio(nextFixedRatio);
                      const ratio = resolveRatio(preset, image, nextFixedRatio);
                      if (ratio && image)
                        setCrop((current) =>
                          fitCropToRatio(current, ratio, image),
                        );
                    })(value);
                }}
              >
                {[
                  { label: "自由", value: "free" },
                  { label: "固定", value: "fixed" },
                  { label: "原图", value: "original" },
                  ...["1:1", "4:3", "16:9", "9:16"],
                ].map((item) => {
                  const option =
                    typeof item === "object"
                      ? item
                      : { value: item, label: item };
                  return (
                    <ToggleGroupItem
                      key={String(option.value)}
                      value={String(option.value)}
                    >
                      {option.label}
                    </ToggleGroupItem>
                  );
                })}
              </ToggleGroup>
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button
                onClick={() =>
                  setCrop(
                    aspect
                      ? fitCropToRatio(defaultCrop, aspect, image)
                      : defaultCrop,
                  )
                }
                type={"button"}
                variant={"secondary"}
                size="default"
              >
                {"重置"}
              </Button>
              <Button
                onClick={onClose}
                type={"button"}
                variant={"secondary"}
                size="default"
              >
                {<X data-icon="inline-start" />}
                {"取消"}
              </Button>
              <Button
                onClick={() => onConfirm(crop)}
                disabled={pending}
                type={"button"}
                variant={"default"}
                size="default"
              >
                {<Check data-icon="inline-start" />}
                {awaitingSave ? "重试确认保存" : "确认裁剪"}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const cropLabels = {
  cropArea: "裁剪区域，可用方向键移动",
  nwDragHandle: "从左上角调整裁剪框",
  nDragHandle: "从上边调整裁剪框",
  neDragHandle: "从右上角调整裁剪框",
  eDragHandle: "从右边调整裁剪框",
  seDragHandle: "从右下角调整裁剪框",
  sDragHandle: "从下边调整裁剪框",
  swDragHandle: "从左下角调整裁剪框",
  wDragHandle: "从左边调整裁剪框",
};

function toPercentCrop(crop: ImageCropRect): PercentCrop {
  return {
    unit: "%",
    x: crop.x * 100,
    y: crop.y * 100,
    width: crop.width * 100,
    height: crop.height * 100,
  };
}

function fromPercentCrop(crop: PercentCrop): ImageCropRect {
  const x = clamp(crop.x / 100, 0, 1);
  const y = clamp(crop.y / 100, 0, 1);
  return {
    x,
    y,
    width: clamp(crop.width / 100, 0, 1 - x),
    height: clamp(crop.height / 100, 0, 1 - y),
  };
}

function resolveRatio(
  preset: string,
  image: { width: number; height: number } | null,
  fixedRatio: number | null,
) {
  if (preset === "free" || !image) return null;
  if (preset === "fixed") return fixedRatio;
  if (preset === "original") return image.width / image.height;
  const [width, height] = preset.split(":").map(Number);
  return width > 0 && height > 0 ? width / height : null;
}

function fitCropToRatio(
  crop: ImageCropRect,
  ratio: number,
  image: { width: number; height: number },
): ImageCropRect {
  const normalizedRatio = ratio * (image.height / image.width);
  let width = crop.width;
  let height = width / normalizedRatio;
  if (height > crop.height) {
    height = crop.height;
    width = height * normalizedRatio;
  }
  if (width > 1) {
    width = 1;
    height = width / normalizedRatio;
  }
  if (height > 1) {
    height = 1;
    width = height * normalizedRatio;
  }
  return {
    x: clamp(crop.x + (crop.width - width) / 2, 0, 1 - width),
    y: clamp(crop.y + (crop.height - height) / 2, 0, 1 - height),
    width,
    height,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function formatRatio(width: number, height: number) {
  const divisor = gcd(width, height);
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : Math.max(1, a);
}
