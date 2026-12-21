import {
  createCanvasNode,
  nextCanvasNodeTitle,
} from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import {
  canvasDisplayNames,
  searchCanvasNodes,
} from "@/components/canvas-editor/search/canvas-node-search-state.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { describe, expect, it } from "@jest/globals";

describe("canvas node titles", () => {
  it("distinguishes duplicate display names before filtering without renaming any document node", () => {
    const make = (title: string) => ({
      ...createCanvasNode("text", { x: 0, y: 0 }),
      title,
    });
    const nodes = [
      make("提纲"),
      make("分镜提纲"),
      make("分镜提纲 · 1"),
      make("分镜提纲"),
    ];
    const names = canvasDisplayNames(nodes);
    expect(nodes.map((n) => names.get(n.id))).toEqual([
      "提纲",
      "分镜提纲 · 2",
      "分镜提纲 · 1",
      "分镜提纲 · 3",
    ]);
    expect(searchCanvasNodes(nodes, "分镜提纲 · 3", "all").results).toEqual([
      nodes[3],
    ]);
    expect(nodes.map((n) => n.title)).toEqual([
      "提纲",
      "分镜提纲",
      "分镜提纲 · 1",
      "分镜提纲",
    ]);
  });

  it("numbers the default titles consistently across the canvas, reserving user-written names and matching the stored names", () => {
    const nodes = (
      ["text", "video", "text", "image", "audio", "text"] as const
    ).map((type) => createCanvasNode(type, { x: 0, y: 0 }));
    nodes[2]!.title = "文本 1";
    const raw = nodes.map((n) => n.title);
    const names = canvasDisplayNames(nodes);
    expect(nodes.map((n) => names.get(n.id))).toEqual([
      "文本 2",
      "视频 1",
      "文本 1",
      "图片 1",
      "音频 1",
      "文本 3",
    ]);
    expect(searchCanvasNodes(nodes, "文本 3", "text").results).toEqual([
      nodes[5],
    ]);
    expect(searchCanvasNodes(nodes, "文本内容", "all").results).toEqual([
      nodes[0],
      nodes[5],
    ]);
    expect(nodes.map((n) => n.title)).toEqual(raw);
  });

  it("uses a two-word name and does not append a number", () => {
    const image = createCanvasNode("image", { x: 0, y: 0 });
    const timeline = nextCanvasNodeTitle("时间线", "timeline", [image]);
    expect(image.title).toBe("图片素材");
    expect(timeline).toBe("剪辑时间线");
    expect(image.title).not.toMatch(/\d/);
    expect(timeline).not.toMatch(/\d/);
  });

  it("keeps the same semantic name when another node of that type exists", () => {
    const existing = {
      type: "image",
      title: "图片素材",
    } as CanvasNodeData;
    expect(nextCanvasNodeTitle("图片", "image", [existing])).toBe("图片素材");
    expect(nextCanvasNodeTitle("配色", "cinema_studio", [])).toBe("色彩方案");
  });
});

it("主体与时间线按文档顺序显示编号，跳过已用名称", () => {
  const nodes = [
    { id: "s1", type: "subject", title: "创作主体" },
    { id: "s2", type: "subject", title: "主体 1" },
    { id: "s3", type: "subject", title: "创作主体" },
    { id: "t1", type: "timeline", title: "剪辑时间线" },
    { id: "c1", type: "cinema_studio", title: "摄影相机" },
  ];
  expect([...canvasDisplayNames(nodes).values()]).toEqual([
    "主体 2",
    "主体 1",
    "主体 3",
    "时间线 1",
    "相机 1",
  ]);
});
