import { expect, it } from "@jest/globals";
import { resizeCanvasViewport } from "@/components/canvas-editor/lib/canvas-view-state";
import {
  assetPanelLimit,
  generatorCenter,
  generatorPlacement,
  nodeToolbarTop,
  conversationPanelLimit,
  placeCanvasNode,
  placeCanvasAssets,
} from "@/components/canvas-editor/lib/canvas-work-area";

it("leaves room for a real editing area when resizing the dock", () => {
  expect(conversationPanelLimit(1869, false)).toBe(1433);
  expect(conversationPanelLimit(768, false)).toBe(332);
  expect(conversationPanelLimit(768, true)).toBe(736);
  expect(conversationPanelLimit(350, false)).toBe(320);
});

it("measures the asset rail inside the remaining editor and switches to a sheet when it cannot fit", () => {
  expect(assetPanelLimit(1453)).toBe(480);
  expect(assetPanelLimit(750)).toBe(329);
  expect(assetPanelLimit(701)).toBe(280);
  expect(assetPanelLimit(700)).toBe(0);
});

it("keeps a visible selected node reachable without overriding a deliberate pan or zoom", () => {
  const before = { width: 1132, height: 873 };
  const after = { width: 543, height: 720 };
  const view = { x: 0, y: 0, k: 1 };
  const focus = { width: 320, height: 320, position: { x: 650, y: 276 } };
  const next = resizeCanvasViewport(view, before, after, focus);
  expect(next.x + 650 + 320).toBeLessThanOrEqual(after.width - 16);
  expect(next.x + 650).toBeGreaterThanOrEqual(64);
  expect(next.k).toBe(1);
  const outside = { ...focus, position: { x: 1340, y: 220 } };
  expect(resizeCanvasViewport(view, before, after, outside)).toEqual(
    resizeCanvasViewport(view, before, after),
  );
});

it.each([
  [320, 568],
  [390, 844],
  [420, 717],
])(
  "keeps the selected card, both connectors, and text controls inside %i by %i",
  (width, height) => {
    const focus = { width: 320, height: 320, position: { x: 265, y: 190 } };
    const next = resizeCanvasViewport(
      { x: 20, y: 40, k: 1 },
      { width: 1120, height: 873 },
      { width, height },
      focus,
    );
    const x = next.x + focus.position.x * next.k;
    const y = next.y + focus.position.y * next.k;
    expect(x).toBeGreaterThanOrEqual(46);
    expect(x + focus.width * next.k).toBeLessThanOrEqual(width - 46);
    expect(y - 76).toBeGreaterThanOrEqual(120);
    expect(y + focus.height * next.k).toBeLessThanOrEqual(height - 114);
    expect(next.k).toBeLessThanOrEqual(1);
    const far = resizeCanvasViewport(
      { x: 20, y: 40, k: 0.5 },
      { width: 1120, height: 873 },
      { width, height },
      focus,
    );
    expect(far.k).toBe(0.5);
  },
);

it.each([420, 543, 608, 664])(
  "keeps both video ports outside the creation rail on a %i px stage",
  (width) => {
    const focus = {
      position: { x: 410, y: 170 },
      height: 315,
      width: 560,
      type: "video" as const,
    };
    const result = resizeCanvasViewport(
      { x: 0, y: 0, k: 1 },
      { width: 1132, height: 873 },
      { width, height: 768 },
      focus,
      true,
    );
    const left = result.x + focus.position.x * result.k;
    const top = result.y + focus.position.y * result.k;
    expect(left - 36).toBeGreaterThanOrEqual(52);
    expect(left + focus.width * result.k + 36).toBeLessThanOrEqual(width);
    expect(top).toBeGreaterThanOrEqual(width <= 480 ? 196 : 152);
    expect(top + focus.height * result.k + 20 + 266).toBeLessThanOrEqual(
      768 - 60,
    );
  },
);

it("does not reduce a deliberate small zoom when the selected node already fits", () => {
  const focus = { position: { x: 420, y: 300 }, height: 315, width: 560 };
  const result = resizeCanvasViewport(
    { x: 0, y: 0, k: 0.45 },
    { width: 710, height: 810 },
    { width: 520, height: 810 },
    focus,
    true,
  );
  expect(result.k).toBe(0.45);
  expect(result.x + focus.position.x * result.k).toBeGreaterThanOrEqual(88);
});

it("keeps the node action bar clear of the title when only height shrinks", () => {
  const before = { width: 420, height: 768 };
  const after = { width: 420, height: 610 };
  const focus = { position: { x: 114, y: 242 }, width: 240, height: 135 };
  const view = resizeCanvasViewport(
    { x: 0, y: 0, k: 1 },
    before,
    after,
    focus,
    true,
  );
  expect(view.y + 242).toBeGreaterThanOrEqual(196);
  expect(view.k).toBe(1);
  expect(nodeToolbarTop(120, 163, 76)).toBeGreaterThanOrEqual(163);
  expect(nodeToolbarTop(120, 240, 76)).toBe(164);
  expect(nodeToolbarTop(64, 50, 76)).toBe(64);
});

it("keeps the controls reachable when a short stage cannot fit either side of a node", () => {
  expect(
    generatorPlacement({ width: 420, height: 620 }, 255, 191, "text"),
  ).toEqual({ top: 120, side: "bottom", compact: true });
  expect(
    generatorPlacement({ width: 608, height: 768 }, 329, 191, "text"),
  ).toEqual({ top: 76, side: "top", compact: false });
  expect(
    generatorPlacement({ width: 1132, height: 873 }, 167.5, 320, "image"),
  ).toEqual({ top: 64, side: "bottom", compact: false });
  expect(
    generatorPlacement({ width: 1132, height: 873 }, 170, 315, "video").compact,
  ).toBe(false);
  expect(
    generatorPlacement({ width: 420, height: 850 }, 208, 279, "video").compact,
  ).toBe(false);
  expect(
    generatorPlacement({ width: 420, height: 620 }, 255, 191, "group").compact,
  ).toBe(false);
});
it.each(["image", "video"])(
  "fits the %s toolbar and prompt exactly in 266px",
  (kind) => {
    const stage = { width: 608, height: 800 };
    expect(generatorPlacement(stage, 238, 220, kind).compact).toBe(false);
    expect(generatorPlacement(stage, 239, 220, kind).compact).toBe(true);
  },
);

const size = { width: 320, height: 320 };
const center = { x: 500, y: 400 };
const original = { ...size, position: { x: 340, y: 240 } };

it.each([
  ["image", 266],
  ["video", 266],
  ["text", 206],
  ["audio", 206],
] as const)(
  "leaves screen space for the %s generator without moving an existing node",
  (kind, panelHeight) => {
    const original = { x: 100, y: 436.5 };
    const anchor = generatorCenter(original, kind, 320, 873, 1);
    expect(anchor.y - 160 - 76).toBeGreaterThan(64);
    expect(anchor.y + 160 + 20 + panelHeight).toBeLessThan(873 - 56);
    expect(generatorCenter(original, kind, 320, 480, 1)).toEqual(original);
    const half = generatorCenter(original, kind, 320, 873, 0.5);
    expect((original.y - half.y) * 0.5).toEqual(original.y - anchor.y);
  },
);
it("centers the first toolbar node and places the following ones next to existing nodes", () => {
  expect(placeCanvasNode(center, size, [])).toEqual(original.position);
  const second = placeCanvasNode(center, size, [original]);
  expect(second.x).toBeGreaterThan(660);
  expect(second.y).toBe(240);
  const next = placeCanvasNode(center, size, [
    original,
    { ...size, position: second },
  ]);
  expect(next.x + size.width).toBeLessThan(340);
  expect(original.position).toEqual({ x: 340, y: 240 });
});

it("lays out mixed uploads in one ordered batch clear of the document", () => {
  const image = { width: 320, height: 180 };
  const video = { width: 160, height: 320 };
  const incoming = [image, video, size, image, size];
  const positions = placeCanvasAssets(center, incoming, [original]);
  expect(positions).toHaveLength(incoming.length);
  expect(
    positions[1].x - (positions[0].x + image.width),
  ).toBeGreaterThanOrEqual(60);
  expect(positions[1].y + video.height + 60).toBeLessThanOrEqual(
    positions[3].y,
  );
  incoming.forEach((item, i) => {
    const { x, y } = positions[i];
    expect(
      x + item.width + 60 <= 340 ||
        x >= 720 ||
        y + item.height + 60 <= 240 ||
        y >= 620,
    ).toBe(true);
  });
  expect(original.position).toEqual({ x: 340, y: 240 });
});

it("preserves an explicit insertion point and centers the whole pair on it", () => {
  const box = { width: 320, height: 180 };
  expect(placeCanvasAssets(center, [box, box], [original], true)).toEqual([
    { x: 150, y: 310 },
    { x: 530, y: 310 },
  ]);
  expect(placeCanvasAssets(center, [box], [])).toEqual([{ x: 340, y: 310 }]);
  expect(placeCanvasAssets(center, [], [original])).toEqual([]);
});

it("keeps a gap at negative coordinates and avoids wide and tall occupied areas", () => {
  const left = { position: { x: -800, y: -400 }, width: 900, height: 600 };
  const { x, y } = placeCanvasNode({ x: -500, y: -200 }, size, [left]);
  expect(x > 100 || x + 320 < -800 || y > 200 || y + 320 < -400).toBe(true);
});
