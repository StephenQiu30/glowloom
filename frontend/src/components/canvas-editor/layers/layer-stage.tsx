import { Button } from "@/components/ui/button";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type CSSProperties,
} from "react";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { resizeLayerFromCorner } from "./layer-geometry";
import { LayerAnnotations } from "./layer-annotations";
import type { LayerAnnotation } from "./layer-annotation-model";
import type { BoardImage, LayerBoard } from "./layer-document";

type Gesture = {
  id: number;
  release: () => void;
  x: number;
  y: number;
  layer: BoardImage;
  corner?: string;
  rect: DOMRect;
};
export function LayerStage({
  board,
  files,
  projectID,
  selected,
  onSelect,
  onMove,
  onAnnotations,
  readOnly = false,
  toolbarContainer,
  annotate = false,
}: {
  board: LayerBoard;
  files: CanvasContract.CanvasFileReferenceDTO[];
  projectID: string;
  selected?: string;
  onSelect: (key: string) => void;
  onMove: (next: BoardImage, original: BoardImage) => void;
  onAnnotations: (marks: LayerAnnotation[]) => void;
  readOnly?: boolean;
  toolbarContainer?: HTMLElement | null;
  annotate?: boolean;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<BoardImage>();
  const frame = useRef<number | null>(null);
  const pending = useRef<BoardImage | undefined>(undefined);
  const cancel = useCallback(() => {
    const active = gesture.current;
    gesture.current = null;
    active?.release();
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    pending.current = undefined;
    setPreview(undefined);
  }, []);
  useLayoutEffect(() => {
    return () => {
      if (gesture.current) cancel();
    };
  }, [readOnly, cancel]);
  function down(
    e: PointerEvent<HTMLElement>,
    layer: BoardImage,
    corner?: string,
  ) {
    if (readOnly || e.button !== 0 || !stage.current || gesture.current) return;
    const rect = stage.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(layer.key);
    const target = e.currentTarget,
      id = e.pointerId;
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    gesture.current = {
      id: e.pointerId,
      release: () => {
        window.removeEventListener("keydown", escape, true);
        if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
      },
      x: e.clientX,
      y: e.clientY,
      layer,
      corner,
      rect,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    const g = gesture.current;
    if (readOnly || !g || g.id !== e.pointerId) return;
    const dx = (e.clientX - g.x) / g.rect.width,
      dy = (e.clientY - g.y) / g.rect.height;
    if (!g.corner)
      return {
        ...g.layer,
        x: Math.max(-1, Math.min(2, g.layer.x + dx)),
        y: Math.max(-1, Math.min(2, g.layer.y + dy)),
      };
    return resizeLayerFromCorner(
      g.layer,
      g.corner,
      g.rect,
      e.clientX - g.x,
      e.clientY - g.y,
    );
  }

  return (
    <div
      className="layer-stage"
      style={
        {
          aspectRatio: board.width + "/" + board.height,
          "--layer-ratio": board.width / board.height,
        } as CSSProperties
      }
      ref={stage}
      onPointerMove={(e) => {
        const next = move(e);
        if (next) {
          e.stopPropagation();
          pending.current = next;
          if (frame.current === null)
            frame.current = requestAnimationFrame(() => {
              frame.current = null;
              setPreview(pending.current);
            });
        }
      }}
      onPointerCancel={(e) => {
        if (gesture.current?.id === e.pointerId) cancel();
      }}
      onLostPointerCapture={(e) => {
        if (gesture.current?.id === e.pointerId) cancel();
      }}
      onPointerUp={(e) => {
        const g = gesture.current;
        const next = move(e);
        if (!g || !next) return;
        e.stopPropagation();
        cancel();
        if (
          next.x !== g.layer.x ||
          next.y !== g.layer.y ||
          next.width !== g.layer.width ||
          next.height !== g.layer.height
        )
          onMove(next, g.layer);
      }}
    >
      {board.images
        .filter((i) => !i.hidden)
        .map((item) => (
          <LayerImage
            key={item.key}
            layer={preview?.key === item.key ? preview : item}
            file={files.find((f) => f.referenceKey === item.key)}
            projectID={projectID}
            active={selected === item.key}
            readOnly={readOnly}
            onSelect={onSelect}
            down={down}
          />
        ))}
      {(annotate || board.annotations.length > 0) && (
        <LayerAnnotations
          value={board.annotations}
          onChange={onAnnotations}
          width={board.width}
          height={board.height}
          readOnly={readOnly || !annotate}
          toolbarContainer={toolbarContainer}
        />
      )}
    </div>
  );
}

function LayerImage({
  layer,
  file,
  projectID,
  active,
  readOnly,
  onSelect,
  down,
}: {
  layer: BoardImage;
  file?: CanvasContract.CanvasFileReferenceDTO;
  projectID: string;
  active: boolean;
  readOnly: boolean;
  onSelect: (key: string) => void;
  down: (
    e: PointerEvent<HTMLElement>,
    layer: BoardImage,
    corner?: string,
  ) => void;
}) {
  return (
    <div
      className="layer-image"
      data-active={(active && !readOnly) || undefined}

      style={{
        left: layer.x * 100 + "%",
        top: layer.y * 100 + "%",
        width: layer.width * 100 + "%",
        height: layer.height * 100 + "%",
        transform: "translate(-50%,-50%) rotate(" + layer.rotation + "deg)",
      }}
    >
      <Button
        type="button"
        variant="ghost"
        aria-label={"选择" + layer.name}
        disabled={readOnly}
        className="layer-image-hit"
        onClick={() => onSelect(layer.key)}
        onPointerDown={(e) => down(e, layer)}
      >
        <span
          style={{
            transform:
              "scale(" +
              (layer.flipX ? -1 : 1) +
              "," +
              (layer.flipY ? -1 : 1) +
              ")",
          }}
        >
          <span
            className="layer-crop-source"
            style={
              layer.crop
                ? {
                    left: (-layer.crop.x / layer.crop.width) * 100 + "%",
                    top: (-layer.crop.y / layer.crop.height) * 100 + "%",
                    width: 100 / layer.crop.width + "%",
                    height: 100 / layer.crop.height + "%",
                  }
                : undefined
            }
          >
            {file ? (
              <ProjectMediaPreview
                projectID={projectID}
                id={file.fileId}
                kind="image"
                revision={Number(file.version)}
                fit="contain"
                interactive={false}
                compact
              />
            ) : (
              "图片不可用"
            )}
          </span>
        </span>
      </Button>
      {active &&
        !readOnly &&
        ["nw", "ne", "sw", "se"].map((corner, index) => (
          <Button
            type="button"
            variant="ghost"
            key={corner}
            aria-label={
              "从" + ["左上", "右上", "左下", "右下"][index] + "角缩放图层"
            }
            className={"layer-corner " + corner}
            onPointerDown={(e) => down(e, layer, corner)}
          />
        ))}
    </div>
  );
}
