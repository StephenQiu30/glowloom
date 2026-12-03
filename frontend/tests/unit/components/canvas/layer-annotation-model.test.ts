import { describe, expect, it } from "@jest/globals";
import {
  annotationColors,
  annotationGeometry,
  annotationLimits,
  applyAnnotationEdits,
  extendStroke,
  isLayerAnnotation,
  type AnnotationPoint,
  type LayerAnnotation,
} from "@/components/canvas-editor/layers/layer-annotation-model";

const pen: LayerAnnotation = {
  kind: "pen",
  id: "p",
  color: annotationColors[0].value,
  size: 0.01,
  points: [
    { x: 0, y: 0.5 },
    { x: 1, y: 0.5 },
  ],
};
const label: LayerAnnotation = {
  kind: "text",
  id: "title",
  color: annotationColors[1].value,
  size: 0.1,
  at: { x: 0.5, y: 0.25 },
  text: "分镜",
};

describe("图层标注的显示、导出与协作", () => {
  it("uses normalized artboard coordinates and identical arrow geometry at a different output resolution", () => {
    const arrow: LayerAnnotation = {
      ...pen,
      kind: "arrow",
      points: [
        { x: 0.25, y: 0.5 },
        { x: 0.75, y: 0.5 },
      ],
      style: "dashed",
    };
    const preview = annotationGeometry(arrow, 320, 180),
      exported = annotationGeometry(arrow, 640, 360);
    expect(preview.path).toBe("M80 90 L240 90");
    expect(exported.path).toBe("M160 180 L480 180");
    expect(exported.dash).toEqual(preview.dash.map((n) => 2 * n));
    expect(exported.head).toContain("L480 180");
  });
  it("keeps the two endpoints and bounds each drawn stroke to the service's point budget", () => {
    let points: AnnotationPoint[] = [{ x: 0, y: 0 }];
    for (let n = 1; n <= 1000; n++)
      points = extendStroke(points, { x: n / 1000, y: n / 1000 });
    expect(points.length).toBeLessThanOrEqual(annotationLimits.points);
    expect(points[0]).toEqual({ x: 0, y: 0 });
    expect(points.at(-1)).toEqual({ x: 1, y: 1 });
    expect(isLayerAnnotation({ ...pen, points })).toBe(true);
    expect(isLayerAnnotation({ ...pen, points: [{ x: Infinity, y: 0 }] })).toBe(
      false,
    );
  });
  it("undoes a local erasure alongside a remote edit and refuses to overwrite a changed mark", () => {
    const erasure = [{ before: pen, index: 0 }];
    const remote = { ...label, text: "分镜 B" };
    expect(applyAnnotationEdits([remote], erasure, true)).toEqual([
      pen,
      remote,
    ]);
    expect(
      applyAnnotationEdits(
        [pen, remote],
        [{ before: label, after: { ...label, text: "分镜 A" }, index: 1 }],
      ),
    ).toBeNull();
    expect(applyAnnotationEdits([pen, remote], erasure)).toEqual([remote]);
  });
});
