import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import { RequestError } from "@/lib/request";
import { notifyError } from "@/components/canvas/runtime/components/feedback/error-notification";
import { CanvasNodeCropDialog } from "./canvas-node-crop-dialog.tsx";
import { CanvasNodeSplitDialog } from "./canvas-node-split-dialog.tsx";
import { CanvasNodeUpscaleDialog } from "./canvas-node-upscale-dialog.tsx";
import {
  deriveCanvasImages,
  type CanvasImageDerivationKind,
  type CanvasImageOperation,
} from "../lib/canvas-image-derivation.ts";
import { decodeCanvasImage } from "../lib/canvas-image-data.ts";
import { canvasContentReferenceIdentity } from "../lib/canvas-media-continuity.ts";
import type { CanvasNodeData } from "../types/canvas.ts";
import type { BeginCanvasImageDerivation } from "../types/canvas-document-integration.ts";

type Attempt = {
  key: string;
  controller: AbortController;
  submission?: ReturnType<BeginCanvasImageDerivation>;
  confirmSave?: () => Promise<void>;
  images?: CanvasNodeData[];
  running: boolean;
};

type SourceResult = {
  begin?: BeginCanvasImageDerivation;
} & (
  | { dataUrl: string; decoded: HTMLImageElement; signal: AbortSignal }
  | { error: string; retryable?: boolean }
);

export function CanvasImageDerivation({
  kind,
  source,
  begin,
  readOnly,
  onApplyLocal,
  onApplied,
  onClose,
}: {
  kind: CanvasImageDerivationKind;
  source: CanvasNodeData;
  begin?: BeginCanvasImageDerivation;
  readOnly?: boolean;
  onApplyLocal: (
    images: CanvasNodeData[],
    signal: AbortSignal,
  ) => Promise<void>;
  onApplied: (images: CanvasNodeData[]) => void;
  onClose: () => void;
}) {
  const attemptRef = useRef<Attempt | null>(null);
  const [pending, setPending] = useState(false);
  const [awaitingSave, setAwaitingSave] = useState(false);
  const [opening] = useState({ node: source, begin });
  const [retired, setRetired] = useState(false);
  const [loadAttempt, retryRead] = useState(0);
  const [result, setResult] = useState<SourceResult>();
  const sameSource =
    opening.begin === begin &&
    opening.node.id === source.id &&
    (begin
      ? canvasContentReferenceIdentity(opening.node) ===
        canvasContentReferenceIdentity(source)
      : opening.node.metadata?.content === source.metadata?.content);
  if (!sameSource && !retired) setRetired(true);
  const sourceCurrent = sameSource && !retired;

  useLayoutEffect(() => () => attemptRef.current?.controller.abort(), []);

  useLayoutEffect(() => {
    if (!sourceCurrent) return;
    const controller = new AbortController();
    let objectURL: string | undefined;
    let sourceSignal = controller.signal;
    const release = () => {
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = undefined;
    };
    async function load() {
      const read = begin?.(opening.node, controller.signal).readSource();
      const signal = read?.signal ?? controller.signal;
      sourceSignal = signal;
      if (read) {
        signal.addEventListener(
          "abort",
          () => {
            release();
            if (!controller.signal.aborted)
              setResult({
                begin,
                error: "来源图片或画布权限已变化，请重新打开图片工具",
              });
          },
          { once: true },
        );
      }
      let dataUrl = opening.node.metadata?.content;
      if (read) {
        const bytes = await read.bytes;
        signal.throwIfAborted();
        dataUrl = objectURL = URL.createObjectURL(bytes);
      }
      if (!dataUrl) throw new Error("来源图片不可用，请重新选择");
      const decoded = await decodeCanvasImage(dataUrl, signal);
      signal.throwIfAborted();
      setResult({ begin, dataUrl, decoded, signal });
    }
    void load().catch((error) => {
      release();
      if (sourceSignal.aborted) return;
      const versionMismatch =
        error instanceof RequestError && error.code === "invalid_receipt";
      setResult({
        begin,
        retryable: !versionMismatch,
        error: versionMismatch
          ? "来源图片的固定版本已不可读取，请重新选择图片"
          : error instanceof Error
            ? error.message
            : "来源图片无法读取",
      });
    });
    return () => {
      controller.abort();
      if (!begin) attemptRef.current?.controller.abort();
      release();
    };
  }, [begin, opening, sourceCurrent, loadAttempt]);

  const active = result?.begin === begin && sourceCurrent ? result : undefined;
  const ready =
    active && "decoded" in active && !active.signal.aborted
      ? active
      : undefined;
  const close = () => {
    attemptRef.current?.controller.abort();
    onClose();
  };

  async function confirm(derivation?: CanvasImageOperation) {
    const previous = attemptRef.current;
    if (
      previous?.running ||
      (!previous?.confirmSave && (!ready || !derivation || readOnly))
    )
      return;
    const key = previous?.confirmSave
      ? previous.key
      : JSON.stringify(derivation);
    const retry = previous && (previous.key === key || previous.confirmSave);
    if (!retry) previous?.controller.abort();
    const attempt: Attempt = retry
      ? { ...previous, running: true }
      : { key, controller: new AbortController(), running: true };
    attemptRef.current = attempt;
    setPending(true);
    let { submission, images, confirmSave } = attempt;
    const { controller } = attempt;
    try {
      if (begin && !submission) submission = begin(source, controller.signal);
      const signal = submission?.signal ?? controller.signal;
      signal.throwIfAborted();
      if (!images) {
        if (!ready || !derivation)
          throw new Error("来源图片不可用，请重新选择");
        ready.signal.throwIfAborted();
        images = deriveCanvasImages(source, ready.decoded, derivation);
      }
      if (submission) {
        confirmSave ??= await submission.submit(images);
        attempt.confirmSave = confirmSave;
        attempt.images = images;
        setAwaitingSave(true);
        await confirmSave();
      } else await onApplyLocal(images, signal);
      signal.throwIfAborted();
      onApplied(images);
    } catch (error) {
      if (!controller.signal.aborted) notifyError(error, "无法保存派生图片");
    } finally {
      if (!controller.signal.aborted) {
        attemptRef.current = {
          ...attempt,
          submission,
          images,
          confirmSave,
          running: false,
        };
        setAwaitingSave(Boolean(confirmSave));
        setPending(false);
      }
    }
  }

  if (!ready) {
    const error = !sourceCurrent
      ? "来源图片已变化，请重新打开图片工具"
      : active && "error" in active
        ? active.error
        : undefined;
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent className="dialog-image-editor max-h-dialog w-full">
          <DialogHeader>
            <DialogTitle>
              {kind === "crop"
                ? "裁剪图片"
                : kind === "split"
                  ? "拆分图片"
                  : "放大图片"}
            </DialogTitle>
            <DialogDescription role={error ? "alert" : "status"}>
              {error ?? "正在读取来源图片…"}
            </DialogDescription>
          </DialogHeader>
          {awaitingSave && (
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => void confirm()}
            >
              {pending ? "正在确认保存…" : "重试确认保存"}
            </Button>
          )}
          {!awaitingSave && active && "error" in active && active.retryable && (
            <Button
              variant="outline"
              onClick={() => {
                setResult(undefined);
                retryRead((value) => value + 1);
              }}
            >
              重试
            </Button>
          )}
        </DialogContent>
      </Dialog>
    );
  }
  const props = {
    dataUrl: ready.dataUrl,
    image: ready.decoded,
    open: true,
    pending: pending || !!readOnly,
    awaitingSave,
    onClose: close,
  };
  switch (kind) {
    case "mask":
      return (
        <MaskDialog
          {...props}
          onConfirm={(params) => void confirm({ kind, params })}
        />
      );
    case "crop":
      return (
        <CanvasNodeCropDialog
          {...props}
          onConfirm={(params) => void confirm({ kind, params })}
        />
      );
    case "split":
      return (
        <CanvasNodeSplitDialog
          {...props}
          onConfirm={(params) => void confirm({ kind, params })}
        />
      );
    case "upscale":
      return (
        <CanvasNodeUpscaleDialog
          {...props}
          onConfirm={(params) => void confirm({ kind, params })}
        />
      );
  }
}

function MaskDialog({
  image,
  onClose,
  onConfirm,
  pending,
  awaitingSave,
}: {
  image: HTMLImageElement;
  onClose: () => void;
  onConfirm: (p: import("../lib/canvas-image-data").CanvasImagePixels) => void;
  pending: boolean;
  awaitingSave: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [marked, setMarked] = useState(false);
  const scale = Math.min(
    1,
    2048 / Math.max(image.naturalWidth, image.naturalHeight),
  );
  const width = Math.max(1, Math.round(image.naturalWidth * scale)),
    height = Math.max(1, Math.round(image.naturalHeight * scale));
  function mark(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = event.currentTarget;
    const ctx = canvas.getContext("2d");
    if (
      pending ||
      awaitingSave ||
      !ctx ||
      !canvas.hasPointerCapture(event.pointerId)
    )
      return;
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) * width) / rect.width,
      y = ((event.clientY - rect.top) * height) / rect.height;
    ctx.lineCap = "round";
    ctx.strokeStyle = "red";
    ctx.lineWidth = (width / rect.width) * 24;
    if (event.type === "pointerdown") {
      ctx.beginPath();
      ctx.moveTo(x - 0.1, y);
    }
    ctx.lineTo(x, y);
    ctx.stroke();
    setMarked(true);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-3xl" data-canvas-shortcuts-ignore>
        <DialogHeader>
          <DialogTitle>局部重绘</DialogTitle>
          <DialogDescription>
            涂抹要修改的区域，下一步在生成面板填写修改要求。红色标记用作参考，原图保留。
          </DialogDescription>
        </DialogHeader>
        <div
          className="relative mx-auto max-h-[60vh] max-w-full"
          style={{
            width: "100%",
            aspectRatio: width / height,
            maxWidth: "min(100%, " + (60 * width) / height + "vh)",
            backgroundImage: "url(" + image.src + ")",
            backgroundSize: "100% 100%",
          }}
        >
          <canvas
            aria-label="涂抹重绘区域"
            ref={ref}
            width={width}
            height={height}
            className="absolute inset-0 size-full cursor-crosshair touch-none opacity-50"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              mark(e);
            }}
            onPointerMove={mark}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={pending || awaitingSave || !marked}
            onClick={() => {
              ref.current?.getContext("2d")?.clearRect(0, 0, width, height);
              setMarked(false);
            }}
          >
            清除
          </Button>
          <Button
            disabled={pending || !marked}
            onClick={() => {
              const canvas = document.createElement("canvas");
              canvas.width = width;
              canvas.height = height;
              const ctx = canvas.getContext("2d");
              if (!ctx || !ref.current) return;
              ctx.drawImage(image, 0, 0, width, height);
              ctx.globalAlpha = 0.5;
              ctx.drawImage(ref.current, 0, 0);
              onConfirm({ width, height, dataUrl: canvas.toDataURL() });
            }}
          >
            {awaitingSave ? "重试保存" : "下一步"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
