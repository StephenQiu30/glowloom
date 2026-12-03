"use client";

import {
  memo,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/feedback/notification";
import {
  LayerAnnotationToolbar,
  arrowWidths,
  type AnnotationTool,
} from "./layer-annotation-toolbar";
import {
  annotationColors,
  annotationFont,
  annotationGeometry,
  annotationLimits,
  annotationLineHeight,
  applyAnnotationEdits,
  extendStroke,
  markPoints,
  type AnnotationEdit,
  type AnnotationPoint,
  type ArrowStyle,
  type LayerAnnotation,
} from "./layer-annotation-model";
export {
  paintLayerAnnotations,
  type LayerAnnotation,
} from "./layer-annotation-model";

type Gesture = {
  pointer: number;
  start: AnnotationPoint;
  mode: "draw" | "move" | "scale";
  mark: LayerAnnotation;
  original?: LayerAnnotation;
};
const clamp = (n: number) => Math.min(1, Math.max(0, n));
function bounds(mark: LayerAnnotation, width: number, height: number) {
  const p = markPoints(mark),
    xs = p.map((v) => v.x),
    ys = p.map((v) => v.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  const size = mark.size * Math.min(width, height);
  if (mark.kind === "text") {
    const lines = mark.text.split("\n");
    return {
      x,
      y,
      w:
        Math.max(
          size * 0.6,
          Math.max(...lines.map((l) => Array.from(l).length)) * size * 0.8,
        ) / width,
      h: (lines.length * size * annotationLineHeight) / height,
    };
  }
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function transformed(
  mark: LayerAnnotation,
  start: AnnotationPoint,
  end: AnnotationPoint,
  scale: boolean,
  width: number,
  height: number,
): LayerAnnotation {
  const box = bounds(mark, width, height);
  const dx = Math.min(1 - box.x - box.w, Math.max(-box.x, end.x - start.x));
  const dy = Math.min(1 - box.y - box.h, Math.max(-box.y, end.y - start.y));
  const radius = (p: AnnotationPoint) =>
    Math.hypot((p.x - box.x) * width, (p.y - box.y) * height);
  const factor = scale
    ? Math.max(0.1, radius(end) / Math.max(1, radius(start)))
    : 1;
  const move = (p: AnnotationPoint) =>
    scale
      ? {
          x: clamp(box.x + (p.x - box.x) * factor),
          y: clamp(box.y + (p.y - box.y) * factor),
        }
      : { x: clamp(p.x + dx), y: clamp(p.y + dy) };
  const size = Math.min(1, mark.size * factor);
  if (mark.kind === "text") return { ...mark, size, at: move(mark.at) };
  if (mark.kind === "arrow")
    return {
      ...mark,
      size,
      points: [move(mark.points[0]), move(mark.points[1])],
    };
  return { ...mark, size, points: mark.points.map(move) };
}

const Mark = memo(function Mark({
  mark,
  width,
  height,
  editable,
}: {
  mark: LayerAnnotation;
  width: number;
  height: number;
  editable: boolean;
}) {
  const { first, size, points, path, head, dash } = annotationGeometry(
    mark,
    width,
    height,
  );
  return (
    <g
      data-annotation-id={mark.id}
      pointerEvents={editable ? "visiblePainted" : "none"}
      fill={mark.color}
      stroke={mark.color}
      strokeWidth={size}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {mark.kind === "text" ? (
        <text
          x={first.x}
          y={first.y + size}
          fontFamily={annotationFont}
          fontSize={size}
          stroke="none"
          xmlSpace="preserve"
        >
          {mark.text.split("\n").map((line, i) => (
            <tspan
              key={i}
              x={first.x}
              y={first.y + size * (1 + i * annotationLineHeight)}
            >
              {line}
            </tspan>
          ))}
        </text>
      ) : points.length === 1 ? (
        <circle cx={first.x} cy={first.y} r={size / 2} stroke="none" />
      ) : (
        <>
          <path
            d={path}
            fill="none"
            strokeDasharray={dash.length ? dash.join(" ") : undefined}
          />
          {head && <path d={head} fill="none" />}
        </>
      )}
    </g>
  );
});
type LayerAnnotationsProps = {
  value: readonly LayerAnnotation[];
  onChange: (next: LayerAnnotation[]) => void;
  width: number;
  height: number;
  readOnly?: boolean;
  toolbarContainer?: HTMLElement | null;
};

export function LayerAnnotations(props: LayerAnnotationsProps) {
  return <AnnotationEditor key={props.readOnly ? "read" : "edit"} {...props} />;
}

function AnnotationEditor({
  value,
  onChange,
  width,
  height,
  readOnly = false,
  toolbarContainer,
}: LayerAnnotationsProps) {
  const [tool, setTool] = useState<AnnotationTool>("");
  const [color, setColor] = useState<string>(annotationColors[0].value);
  const [penSize, setPenSize] = useState(4),
    [arrowSize, setArrowSize] = useState<number>(arrowWidths.中),
    [style, setStyle] = useState<ArrowStyle>("solid");
  const [selected, select] = useState(""),
    [preview, setPreview] = useState<LayerAnnotation>();
  const [text, setText] = useState<{
    id: string;
    at: AnnotationPoint;
    draft: string;
    original?: Extract<LayerAnnotation, { kind: "text" }>;
  }>();
  const [past, setPast] = useState<AnnotationEdit[][]>([]),
    [future, setFuture] = useState<AnnotationEdit[][]>([]);
  const gesture = useRef<Gesture | null>(null),
    frame = useRef<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  const stop = () => {
    gesture.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setPreview(undefined);
  };
  const apply = (edits: AnnotationEdit[], reverse = false) => {
    if (readOnly || !edits.length) return false;
    const next = applyAnnotationEdits(value, edits, reverse);
    if (!next) {
      toast.warning(
        value.length >= annotationLimits.marks
          ? "画板标注已达上限"
          : "标注已发生变化，请重新选择",
      );
      return false;
    }
    onChange(next);
    return true;
  };
  const commit = (edits: AnnotationEdit[]) => {
    if (apply(edits)) {
      setPast((p) => [...p.slice(1 - annotationLimits.marks), edits]);
      setFuture([]);
    }
  };
  const undo = () => {
    const edit = past.at(-1);
    if (edit && apply(edit, true)) {
      setPast((p) => p.slice(0, -1));
      setFuture((f) => [...f, edit]);
    }
  };
  const redo = () => {
    const edit = future.at(-1);
    if (edit && apply(edit)) {
      setFuture((f) => f.slice(0, -1));
      setPast((p) => [...p, edit]);
    }
  };
  const point = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    return {
      x: Number(clamp((e.clientX - r.left) / r.width).toFixed(5)),
      y: Number(clamp((e.clientY - r.top) / r.height).toFixed(5)),
    };
  };
  const commitText = () => {
    if (!text) return;
    const draft = text.draft.trimEnd();
    if ((text.original?.text ?? "") !== draft)
      commit([
        {
          before: text.original,
          after: draft
            ? {
                kind: "text",
                id: text.id,
                at: text.at,
                text: draft,
                size:
                  text.original?.size ??
                  Math.min(1, 24 / Math.min(width, height)),
                color: text.original?.color ?? color,
              }
            : undefined,
          index: text.original
            ? value.findIndex((v) => v.id === text.id)
            : value.length,
        },
      ]);
    setText(undefined);
  };
  const findMark = (target: EventTarget | null) =>
    target instanceof Element
      ? value.find(
          (v) =>
            v.id ===
            target
              .closest("[data-annotation-id]")
              ?.getAttribute("data-annotation-id"),
        )
      : undefined;
  const down = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (readOnly || e.button !== 0 || gesture.current) return;
    const hit = findMark(e.target),
      scaling = (e.target as Element).hasAttribute("data-scale-mark");
    if (!tool && !hit && !scaling) return;
    e.stopPropagation();
    e.preventDefault();
    svg.current?.focus({ preventScroll: true });
    const at = point(e);
    if (tool === "eraser") {
      if (hit) {
        commit([{ before: hit, index: value.indexOf(hit) }]);
        select("");
      }
      return;
    }
    if (tool === "text") {
      const original = hit?.kind === "text" ? hit : undefined;
      setText({
        id: original?.id ?? crypto.randomUUID(),
        at: original?.at ?? at,
        draft: original?.text ?? "",
        original,
      });
      return;
    }
    const original = scaling
      ? value.find((m) => m.id === selected)
      : !tool
        ? hit
        : undefined;
    const size = Math.min(
      1,
      (tool === "arrow" ? arrowSize : penSize) / Math.min(width, height),
    );
    const common = { id: crypto.randomUUID(), size, color };
    const mark: LayerAnnotation =
      original ??
      (tool === "arrow"
        ? { ...common, kind: "arrow", style, points: [at, at] }
        : { ...common, kind: "pen", points: [at] });
    gesture.current = {
      pointer: e.pointerId,
      start: at,
      mark,
      original,
      mode: original ? (scaling ? "scale" : "move") : "draw",
    };
    select(original?.id ?? "");
    setPreview(mark);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const update = (e: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    const end = point(e);
    if (g.original)
      g.mark = transformed(
        g.original,
        g.start,
        end,
        g.mode === "scale",
        width,
        height,
      );
    else if (g.mark.kind === "pen")
      g.mark = { ...g.mark, points: extendStroke(g.mark.points, end) };
    else if (g.mark.kind === "arrow")
      g.mark = { ...g.mark, points: [g.start, end] };
  };
  const finish = (e: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    e.stopPropagation();
    update(e);
    stop();
    if (
      g.mark.kind === "arrow" &&
      g.mark.points[0].x === g.mark.points[1].x &&
      g.mark.points[0].y === g.mark.points[1].y
    )
      return;
    const changed = JSON.stringify(g.original) !== JSON.stringify(g.mark);
    if (changed)
      commit([
        {
          before: g.original,
          after: g.mark,
          index: g.original ? value.indexOf(g.original) : value.length,
        },
      ]);
    if (g.original) select(g.mark.id);
  };
  const changeTool = (next: AnnotationTool) => {
    stop();
    commitText();
    select("");
    setTool(next);
  };
  const active = value.find((m) => m.id === selected),
    box = active && !tool ? bounds(preview ?? active, width, height) : null;
  const toolbar = (
    <LayerAnnotationToolbar
      tool={tool}
      setTool={changeTool}
      color={color}
      setColor={setColor}
      size={penSize}
      setSize={setPenSize}
      arrowSize={arrowSize}
      setArrowSize={setArrowSize}
      style={style}
      setStyle={setStyle}
      undo={undo}
      redo={redo}
      canUndo={!!past.length}
      canRedo={!!future.length}
    />
  );
  return (
    <>
      <svg
        ref={svg}
        className="pointer-events-none absolute inset-0 h-full w-full overflow-hidden outline-none"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-label="图层标注画板"
        tabIndex={readOnly ? -1 : 0}
        onPointerDown={down}
        onPointerMove={(e) => {
          if (!gesture.current) return;
          e.stopPropagation();
          update(e);
          if (frame.current === null)
            frame.current = requestAnimationFrame(() => {
              frame.current = null;
              setPreview(gesture.current?.mark);
            });
        }}
        onPointerUp={finish}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onDoubleClick={(e) => {
          const m = findMark(e.target);
          if (!readOnly && m?.kind === "text") {
            e.stopPropagation();
            setText({ id: m.id, at: m.at, draft: m.text, original: m });
          }
        }}
        onKeyDown={(e) => {
          if (readOnly) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            stop();
            setTool("");
            select("");
          } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
            e.stopPropagation();
            e.preventDefault();
            if (e.shiftKey) redo();
            else undo();
          } else if (active && (e.key === "Delete" || e.key === "Backspace")) {
            e.preventDefault();
            e.stopPropagation();
            commit([{ before: active, index: value.indexOf(active) }]);
            select("");
          }
        }}
      >
        {!readOnly && tool && (
          <rect
            x={0}
            y={0}
            width={width}
            height={height}
            fill="transparent"
            pointerEvents="all"
            className="cursor-crosshair touch-none"
          />
        )}
        {value
          .filter((m) => m.id !== preview?.id && m.id !== text?.id)
          .map((mark) => (
            <Mark
              key={mark.id}
              mark={mark}
              width={width}
              height={height}
              editable={!readOnly}
            />
          ))}
        {preview && (
          <Mark mark={preview} width={width} height={height} editable={false} />
        )}
        {box && (
          <g stroke="var(--ring)" fill="none">
            <rect
              x={box.x * width}
              y={box.y * height}
              width={box.w * width}
              height={box.h * height}
              vectorEffect="non-scaling-stroke"
            />
            <rect
              data-scale-mark
              x={(box.x + box.w) * width - 5}
              y={(box.y + box.h) * height - 5}
              width={10}
              height={10}
              fill="var(--background)"
              pointerEvents="all"
              className="cursor-nwse-resize"
            />
          </g>
        )}
      </svg>
      {text && !readOnly && (
        <Textarea
          autoFocus
          aria-label="标注文字"
          placeholder="输入文字"
          value={text.draft}
          maxLength={annotationLimits.text}
          className="absolute min-h-10 w-40 max-w-full"
          style={{
            left: `min(${text.at.x * 100}%, max(0px, 100% - 10rem))`,
            top: `min(${text.at.y * 100}%, max(0px, 100% - 3rem))`,
          }}
          data-canvas-shortcuts-ignore
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => setText({ ...text, draft: e.target.value })}
          onBlur={commitText}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              setText(undefined);
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              commitText();
            }
          }}
        />
      )}
      {!readOnly &&
        (toolbarContainer ? (
          createPortal(toolbar, toolbarContainer)
        ) : (
          <div className="pointer-events-none absolute inset-x-0 top-1 flex justify-center">
            {toolbar}
          </div>
        ))}
    </>
  );
}
