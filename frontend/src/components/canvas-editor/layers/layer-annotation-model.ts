// Positions and sizes are fractions of the original artboard, independent of canvas zoom.
export type AnnotationPoint = { x: number; y: number };
export const annotationColors = [
  { name: "红色", value: "#ff3b30" },
  { name: "黄色", value: "#ffcc00" },
  { name: "绿色", value: "#34c759" },
  { name: "蓝色", value: "#007aff" },
  { name: "黑色", value: "#000000" },
  { name: "白色", value: "#ffffff" },
] as const;
export const annotationLimits = {
  marks: 128,
  points: 256,
  text: 2000,
} as const;
export type ArrowStyle = "solid" | "dashed" | "dotted";
type CommonMark = { id: string; color: string; size: number };
export type LayerAnnotation = CommonMark &
  (
    | { kind: "pen"; points: AnnotationPoint[] }
    | {
        kind: "arrow";
        points: [AnnotationPoint, AnnotationPoint];
        style: ArrowStyle;
      }
    | { kind: "text"; at: AnnotationPoint; text: string }
  );
export function isLayerAnnotation(value: unknown): value is LayerAnnotation {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const point = (p: unknown): p is AnnotationPoint => {
    if (!p || typeof p !== "object") return false;
    const { x, y } = p as AnnotationPoint;
    return (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      x >= 0 &&
      x <= 1 &&
      y >= 0 &&
      y <= 1
    );
  };
  if (
    typeof v.id !== "string" ||
    !v.id ||
    Array.from(v.id).length > 128 ||
    !annotationColors.some((c) => c.value === v.color) ||
    typeof v.size !== "number" ||
    !Number.isFinite(v.size) ||
    v.size <= 0 ||
    v.size > 1
  )
    return false;
  if (v.kind === "text")
    return (
      point(v.at) &&
      typeof v.text === "string" &&
      v.text.length > 0 &&
      Array.from(v.text).length <= annotationLimits.text
    );
  if (!Array.isArray(v.points) || !v.points.every(point)) return false;
  if (v.kind === "arrow")
    return (
      v.points.length === 2 &&
      ["solid", "dashed", "dotted"].includes(String(v.style))
    );
  return (
    v.kind === "pen" &&
    v.points.length > 0 &&
    v.points.length <= annotationLimits.points
  );
}

export function extendStroke(
  points: AnnotationPoint[],
  point: AnnotationPoint,
) {
  const last = points.at(-1);
  if (last?.x === point.x && last.y === point.y) return points;
  // Keep both endpoints and bound the collaborative document even during a long gesture.
  if (points.length >= annotationLimits.points)
    points = points.filter((_, i) => i % 2 === 0 || i === points.length - 1);
  return [...points, point];
}

export function markPoints(mark: LayerAnnotation) {
  return mark.kind === "text" ? [mark.at] : mark.points;
}

/** Both the live overlay and the exported PNG use the same artboard-space geometry. */
export function annotationGeometry(
  mark: LayerAnnotation,
  width: number,
  height: number,
) {
  const size = mark.size * Math.min(width, height);
  const points = markPoints(mark).map((p) => ({
    x: p.x * width,
    y: p.y * height,
  }));
  const [first] = points;
  const path = points
    .map((p, i) => (i ? "L" : "M") + p.x + " " + p.y)
    .join(" ");
  let head = "";
  let dash: number[] = [];
  if (mark.kind === "arrow") {
    const end = points[1];
    const angle = Math.atan2(end.y - first.y, end.x - first.x);
    const length = Math.min(
      size * 4,
      Math.hypot(end.x - first.x, end.y - first.y) * 0.5,
    );
    const wing = (sign: number) =>
      [
        end.x - length * Math.cos(angle + (sign * Math.PI) / 6),
        end.y - length * Math.sin(angle + (sign * Math.PI) / 6),
      ].join(" ");
    head = "M" + wing(1) + " L" + end.x + " " + end.y + " L" + wing(-1);
    dash =
      mark.style === "dashed"
        ? [size * 3, size * 2]
        : mark.style === "dotted"
          ? [size * 0.15, size * 2]
          : [];
  }
  return { first, points, size, path, head, dash };
}

export const annotationFont = 'system-ui, "PingFang SC", sans-serif';
export const annotationLineHeight = 1.25;

export function paintLayerAnnotations(
  ctx: CanvasRenderingContext2D,
  marks: readonly LayerAnnotation[],
  width: number,
  height: number,
) {
  ctx.save();
  try {
    for (const mark of marks) {
      const { first, points, size, path, head, dash } = annotationGeometry(
        mark,
        width,
        height,
      );
      ctx.fillStyle = ctx.strokeStyle = mark.color;
      ctx.lineWidth = size;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.setLineDash(dash);
      if (mark.kind === "text") {
        ctx.font = `${size}px ${annotationFont}`;
        ctx.textBaseline = "alphabetic";
        mark.text
          .split("\n")
          .forEach((line, i) =>
            ctx.fillText(
              line,
              first.x,
              first.y + size * (1 + i * annotationLineHeight),
            ),
          );
      } else if (points.length === 1) {
        ctx.beginPath();
        ctx.arc(first.x, first.y, size / 2, 0, 2 * Math.PI);
        ctx.fill();
      } else {
        ctx.stroke(new Path2D(path));
        if (head) {
          ctx.setLineDash([]);
          ctx.stroke(new Path2D(head));
        }
      }
    }
  } finally {
    ctx.restore();
  }
}

export type AnnotationEdit = {
  before?: LayerAnnotation;
  after?: LayerAnnotation;
  index: number;
};

/** Only the touched marks may be replaced. Changes by another editor keep their order and content. */
export function applyAnnotationEdits(
  current: readonly LayerAnnotation[],
  edits: readonly AnnotationEdit[],
  reverse = false,
) {
  const result = [...current];
  for (const edit of reverse ? [...edits].reverse() : edits) {
    const before = reverse ? edit.after : edit.before,
      after = reverse ? edit.before : edit.after;
    const id = (before ?? after)?.id;
    const at = result.findIndex((mark) => mark.id === id);
    if (
      before
        ? at < 0 ||
          (result[at] !== before &&
            JSON.stringify(result[at]) !== JSON.stringify(before))
        : at >= 0
    )
      return null;
    if (after) {
      if (at >= 0) result[at] = after;
      else result.splice(Math.min(edit.index, result.length), 0, after);
    } else if (at >= 0) result.splice(at, 1);
  }
  return result.length <= annotationLimits.marks ? result : null;
}
