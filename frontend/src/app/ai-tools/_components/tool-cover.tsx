import Image from "next/image";
import type { Tool } from "./catalog";

export function ToolCover({ tool, eager }: { tool: Tool; eager?: boolean }) {
  return (
    <Image
      src={tool.cover ?? `/design/tools/${tool.id}.webp`}
      alt=""
      fill
      loading={eager ? "eager" : "lazy"}
      unoptimized
      className="pointer-events-none object-cover"
      style={
        tool.coverPosition ? { objectPosition: tool.coverPosition } : undefined
      }
    />
  );
}
