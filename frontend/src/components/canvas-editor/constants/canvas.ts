import { CanvasNodeType } from "../types/canvas.ts";
import type { CanvasNodeMetadata } from "../types/canvas.ts";
import { getNodeSpec as getRegistryNodeSpec } from "../lib/node-registry.ts";

type CanvasNodeSpec = {
  width: number;
  height: number;
  title: string;
  metadata?: CanvasNodeMetadata;
};

export const NODE_SPECS = {
  [CanvasNodeType.Image]: {
    width: 320,
    height: 320,
    title: "图片",
    metadata: { content: "", status: "idle" },
  },
  [CanvasNodeType.Text]: {
    width: 320,
    height: 320,
    title: "文本",
    metadata: { content: "", status: "idle", fontSize: 13 },
  },
  [CanvasNodeType.Config]: {
    width: 624,
    height: 352,
    title: "生成配置",
    metadata: { content: "", status: "idle", generationMode: "image" },
  },
  [CanvasNodeType.Video]: {
    width: (320 * 16) / 9,
    height: 320,
    title: "视频",
    metadata: { content: "", status: "idle" },
  },
  [CanvasNodeType.Audio]: {
    width: 320,
    height: 320,
    title: "音频",
    metadata: { content: "", status: "idle" },
  },
  [CanvasNodeType.Group]: {
    width: 760,
    height: 480,
    title: "组",
    metadata: { status: "idle" },
  },
} satisfies Record<CanvasNodeType, CanvasNodeSpec>;

// Return built-in specs directly and resolve plugin types from the registry.
export function getNodeSpec(type: string) {
  if ((Object.values(CanvasNodeType) as string[]).includes(type))
    return NODE_SPECS[type as CanvasNodeType];
  const spec = getRegistryNodeSpec(type);
  return {
    width: spec.width,
    height: spec.height,
    title: spec.title,
    metadata: spec.metadata,
  };
}
