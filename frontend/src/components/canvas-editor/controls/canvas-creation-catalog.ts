import { createElement } from "react";
import { Film, MapPin, UserRound } from "lucide-react";
import {
  listNodeDefinitions,
  useNodeRegistryVersion,
} from "../lib/node-registry.ts";
import { builtinNodeDefinitions } from "../nodes/builtin-nodes.tsx";
import { stickyNoteType } from "../lib/canvas-sticky-note.ts";

export const dramaCreationOptions = [
  { type: "drama:character", title: "角色", icon: createElement(UserRound) },
  { type: "drama:scene", title: "场景", icon: createElement(MapPin) },
  { type: "drama:storyboard", title: "分镜故事板", icon: createElement(Film) },
] as const;

export const connectionDefinitions = builtinNodeDefinitions.filter(
  ({ type, showInCreateMenu }) =>
    showInCreateMenu !== false && type !== "group" && type !== stickyNoteType,
);

export function useCreationDefinitions() {
  useNodeRegistryVersion();
  return listNodeDefinitions().filter(
    (definition) => definition.showInCreateMenu !== false,
  );
}

// Registration order is the display order. Unknown plugin nodes stay available in More.
export function creationSection(type: string) {
  switch (type) {
    case "text":
    case "image":
    case "video":
    case "audio":
    case "timeline":
      return "direct";
    case "subject":
    case "director":
      return type;
    case "config":
      return "settings";
    default:
      return "more";
  }
}
