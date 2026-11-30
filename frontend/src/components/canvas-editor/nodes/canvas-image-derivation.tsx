import { useEffect, useRef, useState } from "react";
import { notifyError } from "@/components/canvas/runtime/components/feedback/error-notification";
import { CanvasNodeCropDialog } from "./canvas-node-crop-dialog.tsx";
import { CanvasNodeSplitDialog } from "./canvas-node-split-dialog.tsx";
import { CanvasNodeUpscaleDialog } from "./canvas-node-upscale-dialog.tsx";
import {
  deriveCanvasImages,
  type CanvasImageDerivationKind,
  type CanvasImageOperation,
  type CanvasImageSource,
} from "../lib/canvas-image-derivation.ts";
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
  source: CanvasImageSource;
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
  useEffect(() => () => attemptRef.current?.controller.abort(), []);

  async function confirm(derivation: CanvasImageOperation) {
    if (readOnly || attemptRef.current?.running) return;
    const key = JSON.stringify([
      canvasContentReferenceIdentity(source) ?? source.content,
      derivation,
    ]);
    const previous = attemptRef.current;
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
      submission ??= begin?.(source, controller.signal);
      const signal = submission?.signal ?? controller.signal;
      images ??= await deriveCanvasImages(source, derivation, signal);
      signal.throwIfAborted();
      if (submission) {
        confirmSave ??= await submission.submit(images);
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

  const props = {
    dataUrl: source.content,
    open: true,
    pending: pending || readOnly,
    awaitingSave,
    onClose: () => {
      attemptRef.current?.controller.abort();
      onClose();
    },
  };
  switch (kind) {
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
