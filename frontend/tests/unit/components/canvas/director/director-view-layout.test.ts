import {
  directorFitView,
  directorViewLayout,
  directorViewPoint,
} from "@/components/canvas-editor/director/director-view-layout.ts";
import {
  directorLightAngles,
  directorLightRotation,
} from "@/components/canvas-editor/director/director-light-angles.ts";

import { describe, expect, it } from "@jest/globals";

const options = {
  split: false,
  compact: false,
  cameraMain: false,
  previewVisible: true,
  previewPercent: 30,
};
describe("director viewport isolation", () => {
  it("splits into nonoverlapping editable and camera regions even with floating preview hidden", () => {
    const view = directorViewLayout(1000, 600, 16 / 9, {
      ...options,
      split: true,
      previewVisible: false,
    });
    expect(view.editor).toEqual({ x: 0, y: 0, width: 500, height: 600 });
    expect(directorViewPoint(view.main, 250, 300)).toEqual([0, 0]);
    expect(directorViewPoint(view.main, 750, 300)).toBeNull();
    expect(directorViewPoint(view.preview!, 750, 300)).toEqual([0, 0]);
    expect(view.preview!.width / view.preview!.height).toBeCloseTo(16 / 9);
  });
  it("letterboxes camera selection rays and keeps portrait capture aspect independent", () => {
    const view = directorViewLayout(1000, 600, 9 / 16, {
      ...options,
      cameraMain: true,
      previewVisible: false,
    });
    expect(directorViewPoint(view.main, 500, 300)).toEqual([0, 0]);
    expect(directorViewPoint(view.main, 10, 300)).toBeNull();
    expect(view.main.width / view.main.height).toBeCloseTo(9 / 16);
    expect(view.preview).toBeNull();
  });
  it("compact playback uses all available space, independent of editor split", () => {
    const view = directorViewLayout(1000, 600, 16 / 9, {
      ...options,
      compact: true,
      split: true,
    });
    expect(view.preview!.width).toBe(1000);
    expect(directorViewPoint(view.preview!, 500, 300)).toEqual([0, 0]);
  });
  it("keeps a portrait floating preview anchored to the right edge", () => {
    const view = directorViewLayout(1000, 600, 9 / 16, options);
    expect(view.preview!.x + view.preview!.width).toBe(988);
    expect(view.preview!.height).toBe(180);
    expect(view.preview!.y).toBe(12);
  });
  it.each([
    [390, 430, 16 / 9],
    [360, 185, 9 / 16],
    [1280, 660, 1],
  ])("在 %i × %i 的舞台上调节悬浮预览后仍能操作构图中心", (w, h, aspect) => {
    const small = directorViewLayout(w, h, aspect, {
      ...options,
      previewPercent: 15,
    }).preview!;
    const large = directorViewLayout(w, h, aspect, {
      ...options,
      previewPercent: 45,
    }).preview!;
    expect(large.width).toBeGreaterThan(small.width);
    expect(large.width / large.height).toBeCloseTo(aspect);
    expect(large.x).toBeGreaterThan(w / 2);
    expect(large.y + large.height).toBeLessThan(h / 2);
    expect(directorViewPoint(large, w / 2, h / 2)).toBeNull();
  });
  it("rejects points in letterbox bars and sanitizes invalid ratios", () => {
    const rect = directorFitView(
      { x: 10, y: 20, width: 300, height: 300 },
      NaN,
    );
    expect(Number.isFinite(rect.height)).toBe(true);
    expect(directorViewPoint(rect, 100, 20)).toBeNull();
  });
});
describe("light direction angle controls", () => {
  it.each([
    [0, 45],
    [90, 30],
    [-135, -15],
    [179, 70],
  ])(
    "round trips horizontal %s and elevation %s without Euler-axis assumptions",
    (horizontal, elevation) => {
      const actual = directorLightAngles(
        directorLightRotation(horizontal, elevation),
      );
      expect(actual.horizontal).toBeCloseTo(horizontal);
      expect(actual.elevation).toBeCloseTo(elevation);
    },
  );
  it("clamps elevation to a valid pole", () =>
    expect(
      directorLightAngles(directorLightRotation(0, 140)).elevation,
    ).toBeCloseTo(90));
});
