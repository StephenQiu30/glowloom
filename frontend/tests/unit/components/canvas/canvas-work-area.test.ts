import { expect, it } from "@jest/globals";
import {
  writeCanvasView,
  readCanvasView,
  compactNodeViewport,
  generatorViewport,
  resizeCanvasViewport,
} from "@/components/canvas-editor/lib/canvas-view-state";
import {
  assetPanelLimit,
  assetPromptHeight,
  adjacentNodeCenter,
  compactCreationMenu,
  nodeHeadingStyle,
  generatorCenter,
  generatorInsets,
  generatorFitsBelow,
  generatorFollowOffset,
  generatorPlacement,
  nodeToolbarTop,
  textToolbarAnchor,
  conversationPanelLimit,
  placeCanvasNode,
  placeCanvasAssets,
} from "@/components/canvas-editor/lib/canvas-work-area";

it("keeps long asset prompts scrollable above the canvas tools", () => {
  const size = { width: 1200, height: 873 };
  const available = assetPromptHeight(size, 502);
  expect(available).toBeGreaterThanOrEqual(96);
  expect(502 + 20 + 152 + available).toBeLessThanOrEqual(873 - 56);
  expect(assetPromptHeight(size, 830)).toBe(96);
  expect(assetPromptHeight(size, 240)).toBe(216);
});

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
  ).toEqual({ side: "top", compact: true });
  expect(
    generatorPlacement({ width: 608, height: 768 }, 329, 191, "text"),
  ).toEqual({ side: "top", compact: false });
  expect(
    generatorPlacement({ width: 1132, height: 873 }, 167.5, 320, "image"),
  ).toEqual({ side: "bottom", compact: false, follow: true });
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
    expect(generatorPlacement(stage, 222, 220, kind).compact).toBe(false);
    expect(generatorPlacement(stage, 223, 220, kind).compact).toBe(true);
  },
);

const size = { width: 320, height: 320 };
const center = { x: 500, y: 400 };
const original = { ...size, position: { x: 340, y: 240 } };

it.each([
  ["image", 266],
  ["video", 266],
  ["text", 206],
  ["audio", 204],
] as const)(
  "leaves screen space for the %s generator without moving an existing node",
  (kind, panelHeight) => {
    const original = { x: 100, y: 436.5 };
    const anchor = generatorCenter(original, kind, 320, 873, 1);
    const titleAndTools = kind === "text" ? 76 : 32;
    expect(anchor.y - 160 - titleAndTools).toBeGreaterThan(64);
    if (kind !== "text")
      expect(anchor.y - 160).toBe(873 - anchor.y - 160 - 20 - panelHeight);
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

it("相邻节点留在指定一侧，反复添加就近错开并保留已有分支", () => {
  const source = { ...size, position: { x: 0, y: 0 } };
  const right = { ...size, position: { x: 380, y: 0 } };
  const lower = { ...size, position: { x: 380, y: 380 } };
  expect(adjacentNodeCenter(source, size, true, [source])).toEqual({
    x: 540,
    y: 160,
  });
  expect(adjacentNodeCenter(source, size, true, [source, right])).toEqual({
    x: 540,
    y: 540,
  });
  expect(
    adjacentNodeCenter(source, size, true, [source, right, lower]),
  ).toEqual({ x: 540, y: -220 });
  expect(adjacentNodeCenter(source, size, false, [source, right])).toEqual({
    x: -220,
    y: 160,
  });
  expect(right.position).toEqual({ x: 380, y: 0 });
});

it("根据编辑区宽高选择创建栏或紧凑菜单，横屏也能到达最后一项", () => {
  expect(compactCreationMenu({ width: 1869, height: 929 })).toBe(false);
  expect(compactCreationMenu({ width: 844, height: 390 })).toBe(true);
  expect(compactCreationMenu({ width: 640, height: 900 })).toBe(true);
  expect(compactCreationMenu({ width: 768, height: 610 })).toBe(false);
});

it("生成器在 720 高度时为图像预览留足 280px 并保持手动缩小的视口", () => {
  const n = { ...original, type: "image", width: 320, height: 320 };
  const stage = { width: 1280, height: 720 };
  const target = generatorViewport({ x: 0, y: 0, k: 1 }, stage, n, true, true);
  expect(target.k * 320).toBe(280);
  expect(n.position.y * target.k + target.y).toBe(96);
  expect(
    (n.position.y + 320) * target.k + target.y + 20 + 266,
  ).toBeLessThanOrEqual(720 - 56);
  const manual = { x: 0, y: 0, k: 0.5 };
  expect(generatorViewport(manual, stage, n, true, true)).toBe(manual);
  expect(
    generatorViewport(manual, { width: 844, height: 390 }, n, false, true),
  ).toBe(manual);
  expect(generatorViewport(target, stage, n, true, true)).toBe(target);
});

it("横屏收起左栏后为标题、编辑按钮和底部触控区分别留出空间", () => {
  const stage = { width: 428, height: 390 };
  const target = compactNodeViewport(stage, original, 1, false)!;
  const top = original.position.y * target.k + target.y;
  expect(top - 32).toBeGreaterThanOrEqual(120);
  expect(top + original.height * target.k + 8 + 44).toBeLessThanOrEqual(
    390 - 72,
  );
});

it("收起左栏后生成器两侧只留 16px，窄屏底部避开触控工具栏", () => {
  expect(generatorInsets(608, false)).toEqual({
    top: 76,
    left: 16,
    right: 16,
    bottom: 72,
  });
  expect(generatorInsets(1280, true)).toEqual({
    top: 64,
    left: 72,
    right: 16,
    bottom: 56,
  });
  expect(generatorInsets(420, false).top).toBe(120);
  const n = { ...original, type: "image" };
  const stage = { width: 608, height: 768 };
  const view = generatorViewport({ x: 0, y: 0, k: 1 }, stage, n, false, true);
  expect((n.position.x + n.width / 2) * view.k + view.x).toBe(stage.width / 2);
  expect(
    (n.position.y + n.height) * view.k + view.y + 20 + 266,
  ).toBeLessThanOrEqual(stage.height - 72);
});

it("展开创作面板需要平移时整体居中，已可见的构图不变", () => {
  const n = { ...original, position: { x: 640, y: 305 }, type: "image" };
  const stage = { width: 1869, height: 929 };
  const view = generatorViewport({ x: 0, y: 0, k: 1 }, stage, n, true, true);
  const y = n.position.y * view.k + view.y;
  expect(y).toBe((stage.height - 320 - 20 - 266) / 2);
  expect(generatorViewport(view, stage, n, true, true)).toBe(view);
  const manual = { ...view, y: view.y - 24 };
  expect(generatorViewport(manual, stage, n, true, true)).toBe(manual);
});

it.each([0.05, 0.27, 0.36, 0.5, 0.62, 1, 3])(
  "标题在缩放 %f 时不占用上一排卡片，也不随放大而变大",
  (scale) => {
    const { top, width } = nodeHeadingStyle(320, scale);
    const factor = width / 320;
    expect(top).toBeGreaterThan(-60);
    expect(top + 24 / factor).toBeLessThan(0);
    expect((13 * scale) / factor).toBeLessThanOrEqual(13.001);
    if (scale >= 0.5) expect(width).toBeCloseTo(320 * scale);
  },
);

it.each(["image", "video", "audio"])(
  "centers the %s and generator together without resetting zoom",
  (type) => {
    const node = {
      type,
      width: 320,
      height: 320,
      position: { x: 900, y: 180 },
    };
    const stage = { width: 1400, height: 900 };
    const view = { x: -40, y: 2, k: 0.75 };
    const next = generatorViewport(view, stage, node, true, true, "center");
    expect(next.k).toBe(view.k);
    expect(next.x + 1060 * next.k).toBe(700);
    expect(next.y + 340 * next.k).toBe(
      450 - ((type === "audio" ? 204 : 266) + 20) / 2,
    );
    expect(generatorViewport(next, stage, node, true, true, "center")).toBe(
      next,
    );
  },
);

it("双击短屏节点时即使生成器使用抽屉也能重新定位，单击保留原视口", () => {
  const size = { width: 844, height: 390 };
  const n = {
    type: "image",
    width: 320,
    height: 320,
    position: { x: 550, y: 260 },
  };
  const manual = { x: 0, y: 0, k: 1 };
  expect(generatorViewport(manual, size, n, false, true)).toBe(manual);
  const next = generatorViewport(manual, size, n, false, true, "center");
  expect(next.x + 710 * next.k).toBeCloseTo(size.width / 2);
  expect(next.y + 580 * next.k).toBeLessThan(size.height);
});

it("桌面端平移、拖动和双击聚焦期间生成器始终跟随节点下沿", () => {
  for (const y of [710, 550, 410, 300, 160])
    expect(
      generatorPlacement({ width: 1440, height: 900 }, y, 320, "image"),
    ).toEqual({ side: "bottom", compact: false, follow: true });
});

it("区分完整放得下的生成区和需要在编辑时取景的边缘节点", () => {
  const stage = { width: 1461, height: 772 };
  const padding = generatorInsets(stage.width, true);
  const node = { centerX: 730.5, bottom: 546, kind: "image" };
  expect(generatorFitsBelow(stage, padding, node)).toBe(false);
  expect(generatorFitsBelow(stage, padding, { ...node, bottom: 430 })).toBe(
    true,
  );
  expect(
    generatorFitsBelow(stage, padding, { ...node, bottom: 430, centerX: 350 }),
  ).toBe(false);
  expect(
    generatorFitsBelow(stage, padding, { ...node, bottom: 430, centerX: 1140 }),
  ).toBe(false);
  expect(
    generatorFitsBelow(stage, padding, { ...node, bottom: 490, kind: "text" }),
  ).toBe(true);
});

it.each(["image", "video"])(
  "桌面 %s 搜索与双击同时取景，单击跟随，开始编辑才校正被裁的面板",
  (type) => {
    const stage = { width: 1461, height: 772 };
    const padding = generatorInsets(stage.width, true);
    const node = {
      type,
      width: type === "image" ? 320 : 568.89,
      height: 320,
      position: { x: 300, y: 233 },
    };
    const view = { x: 0, y: 0, k: 1 };
    const nav = generatorViewport(view, stage, node, true, true, "center");
    expect(nav.k).toBe(1);
    expect(nav.y + 233).toBe(83);
    expect(nav.y + 553 + 20 + 266).toBe(689);
    const pressed = { kind: type, bottom: 553, centerX: 300 + node.width / 2 };
    expect(generatorFollowOffset(stage, padding, pressed)).toBe(0);
    expect(generatorFitsBelow(stage, padding, pressed)).toBe(false);
    const editing = generatorViewport(view, stage, node, true, true, "edit");
    expect(320 * editing.k).toBeCloseTo(294);
    expect(editing.y + 233 * editing.k).toBeCloseTo(112);
    expect(editing.y + 553 * editing.k + 20 + 266).toBeCloseTo(
      stage.height - 80,
    );
    expect(editing.x + pressed.centerX * editing.k).toBeCloseTo(
      pressed.centerX,
    );
    expect(generatorViewport(editing, stage, node, true, true, "edit")).toBe(
      editing,
    );
    expect(generatorCenter({ x: 730.5, y: 386 }, type, 320, 772, 1).y).toBe(
      243,
    );
  },
);
it("单击时生成区只在水平方向避开侧栏，提示词完全不可见时交给浮层避让", () => {
  const stage = { width: 1461, height: 772 },
    padding = generatorInsets(stage.width, true);
  const node = { kind: "video", bottom: 546, centerX: 1176 };
  expect(generatorFollowOffset(stage, padding, node)).toBe(-71);
  expect(generatorFollowOffset(stage, padding, node, 752)).toBe(-107);
  expect(generatorFollowOffset(stage, padding, node, 960)).toBe(-211);
  expect(generatorFollowOffset(stage, padding, { ...node, centerX: 180 })).toBe(
    232,
  );
  expect(
    generatorFollowOffset(stage, padding, { ...node, bottom: 742 }),
  ).toBeUndefined();
});

it("长文本跨出画布时，工具栏仍在可用画布内，画布外节点不吸附", () => {
  const viewport = new DOMRect(40, 60, 980, 712);
  const tall = new DOMRect(250, 76, 320, 830);
  const anchor = textToolbarAnchor(tall, viewport);
  expect(anchor.top - 52 - 44).toBeGreaterThanOrEqual(124);
  expect(anchor.top).toBeLessThanOrEqual(716);
  expect(anchor.left + anchor.width / 2).toBe(410);
  const normal = new DOMRect(220, 370, 200, 180);
  expect(textToolbarAnchor(normal, viewport).top).toBe(370);
  const outside = new DOMRect(240, 850, 180, 620);
  expect(textToolbarAnchor(outside, viewport)).toBe(outside);
});

it("persists only pinned node IDs in the existing bounded canvas view", () => {
  const id = "155d32ec-8460-4556-9902-e92fa1a05785";
  let saved = "";
  const storage = {
    getItem: () => saved,
    setItem: (_k: string, v: string) => {
      saved = v;
    },
  };
  expect(
    writeCanvasView(storage, "view", {
      schemaVersion: 1,
      updatedAt: 1,
      view: {
        viewport: { x: 0, y: 0, k: 1 },
        size: { width: 1200, height: 700 },
        backgroundMode: "dots",
        showImageInfo: true,
        showConnections: true,
        miniMap: false,
        snapToGrid: false,
        panel: { open: false, width: 480, tab: "canvas" },
        toolbox: ["private prompt", id],
      },
    }),
  ).toBe(true);
  expect(saved).not.toContain("private prompt");
  expect(readCanvasView(storage, "view")?.view.toolbox).toEqual([id]);
});
