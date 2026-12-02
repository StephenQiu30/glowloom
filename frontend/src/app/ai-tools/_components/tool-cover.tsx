import Image from "next/image";
import type { Tool } from "./catalog";

export function ToolCover({ tool }: { tool: Tool }) {
  return (
    <Image
      src={tool.cover ?? `/design/tools/${tool.id}.webp`}
      alt=""
      fill
      unoptimized
      className="pointer-events-none object-cover"
      style={
        tool.coverPosition ? { objectPosition: tool.coverPosition } : undefined
      }
    />
  );
}
