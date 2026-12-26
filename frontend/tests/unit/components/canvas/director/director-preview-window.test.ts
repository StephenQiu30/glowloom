import { describe, expect, it } from "@jest/globals";
import {
  directorViewLayout,
  moveDirectorPreview,
  resizeDirectorPreview,
  defaultDirectorPreview,
} from "@/components/canvas-editor/director/director-view-layout";
import {
  loadDirectorPreview,
  storeDirectorPreview,
} from "@/components/canvas-editor/director/director-view-preferences";

const views = {
  ...defaultDirectorPreview,
  split: false,
  compact: false,
  cameraMain: false,
  previewVisible: true,
};
describe("悬浮机位", () => {
  it("拖动不改变镜头比例，位置按可移动空间归一且缩放舞台后仍可达", () => {
    const initial = directorViewLayout(900, 500, 16 / 9, views);
    const offset = { x: -221, y: 107 };
    const position = moveDirectorPreview(initial, offset);
    const moved = directorViewLayout(900, 500, 16 / 9, {
      ...views,
      previewPosition: position,
    });
    expect(moved.preview!.x).toBeCloseTo(initial.preview!.x + offset.x);
    expect(moved.preview!.y).toBeCloseTo(initial.preview!.y + offset.y);
    for (const [w, h, a] of [
      [360, 280, 9 / 16],
      [800, 360, 1],
      [1200, 640, 16 / 9],
    ]) {
      const view = directorViewLayout(w, h, a, {
        ...views,
        previewPosition: position,
      });
      expect(view.preview!.x).toBeGreaterThan(0);
      expect(view.preview!.y + view.preview!.height).toBeLessThan(h);
      expect(view.preview!.width / view.preview!.height).toBeCloseTo(a);
      expect(moveDirectorPreview(view, { x: 0, y: 0 }).x).toBeCloseTo(
        position.x,
      );
      expect(moveDirectorPreview(view, { x: 0, y: 0 }).y).toBeCloseTo(
        position.y,
      );
      expect(moveDirectorPreview(view, { x: -2000, y: 2000 })).toEqual({
        x: 0,
        y: 1,
      });
    }
  });
  it("从左下角缩放，固定右上角并限制尺寸", () => {
    const start = directorViewLayout(900, 500, 16 / 9, {
      ...views,
      previewPosition: { x: 0.65, y: 0.2 },
    });
    const changed = resizeDirectorPreview(start, { x: -54, y: 30 });
    const end = directorViewLayout(900, 500, 16 / 9, {
      ...views,
      ...changed,
    }).preview!;
    expect(end.width).toBeGreaterThan(start.preview!.width);
    expect(end.x + end.width).toBeCloseTo(
      start.preview!.x + start.preview!.width,
    );
    expect(end.y).toBeCloseTo(start.preview!.y);
    expect(
      resizeDirectorPreview(start, { x: 1000, y: -500 }).previewPercent,
    ).toBe(15);
    expect(
      resizeDirectorPreview(start, { x: -1000, y: 500 }).previewPercent,
    ).toBe(45);
  });
  it("收起保留锚点但不再遮挡舞台，分屏独立", () => {
    const view = {
      ...views,
      previewPosition: { x: 0, y: 1 },
      previewVisible: false,
    };
    const collapsed = directorViewLayout(680, 420, 1, view);
    expect(collapsed.preview).toBeNull();
    expect(collapsed.floating.x).toBeCloseTo(8.4);
    expect(
      directorViewLayout(680, 420, 1, { ...view, split: true }).preview!.x,
    ).toBeGreaterThanOrEqual(340);
  });
  it("仅保存视图参数，忽略篡改或损坏的偏好", () => {
    const preference = {
      previewPosition: { x: 0.45, y: 0.1 },
      previewPercent: 36,
      visible: false,
    };
    const withExtra = { ...preference, title: "不能存储业务内容" };
    storeDirectorPreview(withExtra);
    expect(loadDirectorPreview()).toEqual(preference);
    storeDirectorPreview({ ...preference, previewPercent: Infinity });
    expect(loadDirectorPreview()).toEqual(defaultDirectorPreview);
  });
});
