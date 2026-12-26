import { dramaBoardSize } from "../lib/drama-document.ts";
import {
  Film,
  StickyNote,
  Type,
  Palette,
  createLucideIcon,
  SquareUserRound,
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

const TimelineIcon = createLucideIcon("canvas-timeline", [
  ["rect", { x: 3, y: 3.5, width: 18, height: 17, rx: 3, key: "frame" }],
  ["path", { d: "M3 9.5h18M9 4v5.5m6-5.5v5.5", key: "tracks" }],
]);

const DirectorStageIcon = createLucideIcon("canvas-director-stage", [
  [
    "path",
    {
      d: "m12 2 6 3.25v6.5L12 15l-6-3.25v-6.5L12 2Zm-6 3.25 6 3.25 6-3.25M12 8.5V15",
      key: "cube",
    },
  ],
  [
    "path",
    {
      d: "M3.25 13.5c-2.1 1.9-.1 4.8 5.75 5.6m-1.4-1.95L9.7 19.3 7.4 21m13.35-7.5c2.1 1.9.1 4.8-5.75 5.6",
      key: "rotation",
    },
  ],
]);

const iconClass = "size-5";

function coreNode(
  type: CanvasNodeType,
  icon: CanvasNodeDefinition["icon"],
  options: Pick<
    CanvasNodeDefinition,
    "showInCreateMenu" | "hasSourceHandle" | "resource"
  > = {},
): CanvasNodeDefinition {
  const spec = NODE_SPECS[type];
  return {
    type,
    icon,
    title: spec.title,
    minimapColor:
      type === CanvasNodeType.Text ? undefined : "var(--node-" + type + ")",
    defaultSize: { width: spec.width, height: spec.height },
    defaultMetadata: spec.metadata,
    ...options,
  };
}

// The order here is shared by the rail, the compact creation menu and the connection picker.
export const builtinNodeDefinitions: CanvasNodeDefinition[] = [
  coreNode(CanvasNodeType.Text, <Type className={iconClass} />, {
    resource: builtinResource,
  }),
  coreNode(CanvasNodeType.Image, <ImageIcon className={iconClass} />, {
    resource: builtinResource,
  }),
  coreNode(CanvasNodeType.Video, <SquarePlay className={iconClass} />, {
    resource: builtinResource,
  }),
  coreNode(CanvasNodeType.Audio, <AudioLines className={iconClass} />, {
    resource: builtinResource,
  }),

  {
    type: "timeline",
    title: "时间线",
    icon: <TimelineIcon className={iconClass} />,
    defaultSize: { width: 1200, height: 207 },
    defaultMetadata: {},
    hidePanel: true,
    hasSourceHandle: false,
  },
  {
    type: "subject",
    title: "主体",
    icon: <SquareUserRound className={iconClass} />,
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
    icon: <DirectorStageIcon className={iconClass} />,
    defaultSize: { width: 320, height: 320 },
    defaultMetadata: {},
    hidePanel: true,
    hasSourceHandle: false,
  },
  {
    type: "drama_board",
    title: "分镜故事板",
    icon: <Film className={iconClass} />,
    defaultSize: dramaBoardSize,
    defaultMetadata: {},
    showInCreateMenu: false,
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
  coreNode(CanvasNodeType.Group, <Group className={iconClass} />),
  coreNode(CanvasNodeType.Config, <Settings2 className={iconClass} />, {
    showInCreateMenu: false,
    hasSourceHandle: false,
  }),
];

let registered = false;
export function registerBuiltinNodes() {
  if (registered) return;
  registered = true;
  registerNodeDefinitions(builtinNodeDefinitions, "builtin");
}
