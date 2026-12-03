import {
  StickyNote,
  Type,
  Palette,
  Clapperboard,
  Contact,
  Box,
  Group,
  Image as ImageIcon,
  AudioLines,
  Settings2,
  Layers,
  SquarePlay,
} from "lucide-react";

import {
  stickyNoteTitle,
  stickyNoteSize,
  stickyNoteType,
} from "../lib/canvas-sticky-note.ts";
import { NODE_SPECS } from "../constants/canvas.ts";
import { registerNodeDefinitions } from "../lib/node-registry.ts";
import { CanvasNodeType, type CanvasNodeData } from "../types/canvas.ts";
import type {
  CanvasNodeDefinition,
  CanvasNodeResource,
} from "../types/canvas-plugin.ts";

// Extensible metadata for built-in nodes, reusing NODE_SPECS for size and initial metadata.
// Rendering remains in canvas-node's internal renderer, so no Content component is provided.
function builtinResource(node: CanvasNodeData): CanvasNodeResource | null {
  if (node.type === CanvasNodeType.Image && node.metadata?.content)
    return { kind: "image", url: node.metadata.content };
  if (node.type === CanvasNodeType.Video && node.metadata?.content)
    return { kind: "video", url: node.metadata.content };
  if (node.type === CanvasNodeType.Audio && node.metadata?.content)
    return { kind: "audio", url: node.metadata.content };
  if (
    node.type === CanvasNodeType.Text &&
    (node.metadata?.content || node.metadata?.prompt)
  )
    return {
      kind: "text",
      text: node.metadata.content || node.metadata.prompt,
    };
  return null;
}

const iconClass = "size-5";

const BUILTIN_DEFINITIONS: CanvasNodeDefinition[] = [
  {
    type: CanvasNodeType.Text,
    title: "文本",
    icon: <Type className={iconClass} />,
    minimapColor: undefined,
    resource: builtinResource,
  },
  {
    type: CanvasNodeType.Image,
    title: "图片",
    icon: <ImageIcon className={iconClass} />,
    minimapColor: "var(--node-image)",
    resource: builtinResource,
  },
  {
    type: CanvasNodeType.Video,
    title: "视频",
    icon: <SquarePlay className={iconClass} />,
    minimapColor: "var(--node-video)",
    resource: builtinResource,
  },
  {
    type: CanvasNodeType.Audio,
    title: "音频",
    icon: <AudioLines className={iconClass} />,
    minimapColor: "var(--node-audio)",
    resource: builtinResource,
  },
  {
    type: CanvasNodeType.Config,
    title: "生成配置",
    showInCreateMenu: false,
    icon: <Settings2 className={iconClass} />,
    minimapColor: "var(--node-config)",
    hasSourceHandle: false,
  },
  {
    type: CanvasNodeType.Group,
    title: "组",
    icon: <Group className={iconClass} />,
    minimapColor: "var(--node-group)",
  },
].map((def) => {
  const spec = NODE_SPECS[def.type];
  return {
    ...def,
    title: spec.title,
    defaultSize: { width: spec.width, height: spec.height },
    defaultMetadata: spec.metadata,
  };
});

let registered = false;
export function registerBuiltinNodes() {
  if (registered) return;
  registered = true;
  const timeline: CanvasNodeDefinition = {
    type: "timeline",
    title: "时间线",
    icon: <Clapperboard className={iconClass} />,
    defaultSize: { width: 1200, height: 208 },
    defaultMetadata: {},
    hidePanel: true,
    hasSourceHandle: false,
  };
  registerNodeDefinitions(
    [
      ...BUILTIN_DEFINITIONS.slice(0, 4),
      timeline,
      {
        type: "subject",
        title: "主体",
        icon: <Contact className={iconClass} />,
        defaultSize: { width: 352, height: 352 },
        defaultMetadata: {},
        hidePanel: true,
      },
      {
        type: "cinema_studio",
        title: "导演工具箱",
        icon: <Palette className={iconClass} />,
        defaultSize: { width: 400, height: 280 },
        defaultMetadata: {},
        hidePanel: true,
        showInCreateMenu: false,
      },
      {
        type: "director",
        title: "3D导演台",
        icon: <Box className={iconClass} />,
        defaultSize: { width: 480, height: 320 },
        defaultMetadata: {},
        hidePanel: true,
        hasSourceHandle: false,
      },
      {
        type: "layer_editor",
        title: "图层编辑",
        icon: <Layers className={iconClass} />,
        defaultSize: { width: 320, height: 320 },
        defaultMetadata: {},
        hidePanel: true,
        hasSourceHandle: false,
      },
      {
        type: stickyNoteType,
        title: stickyNoteTitle,
        icon: <StickyNote className={iconClass} />,
        defaultSize: stickyNoteSize,
        defaultMetadata: {},
        hidePanel: true,
        hasSourceHandle: false,
      },
      ...BUILTIN_DEFINITIONS.slice(4),
    ],
    "builtin",
  );
}
