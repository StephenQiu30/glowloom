import { memo, useMemo, type PointerEvent } from "react";
import { overviewPaths } from "../lib/canvas-overview";
import { getNodeDefinition } from "../lib/node-registry";
import type { CanvasNodeData } from "../types/canvas";

type Props = {
  nodes: CanvasNodeData[];
  selected: ReadonlySet<string>;
  onPress: (event: PointerEvent<SVGSVGElement>) => void;
};

/** The world transform also owns this geometry. Use the editor's spatial
 * index for picking and its normal drag session to commit the release. */
export const CanvasOverview = memo(function CanvasOverview({
  nodes,
  selected,
  onPress,
}: Props) {
  const paths = useMemo(
    () =>
      overviewPaths(nodes, (node) =>
        selected.has(node.id)
          ? "var(--ring)"
          : getNodeDefinition(node.type)?.minimapColor ||
            "var(--muted-foreground)",
      ),
    [nodes, selected],
  );
  if (!nodes.length) return null;
  return (
    <svg
      aria-hidden="true"
      data-canvas-overview={nodes.length}
      className="pointer-events-none absolute top-0 left-0 size-px overflow-visible"
      onPointerDown={onPress}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {paths.map(({ fill, d }) => (
        <path
          key={fill}
          fill={fill}
          fillOpacity={0.44}
          stroke={fill}
          strokeOpacity={0.6}
          strokeWidth={0.6}
          vectorEffect="non-scaling-stroke"
          className="pointer-events-auto cursor-zoom-in"
          d={d}
        />
      ))}
    </svg>
  );
});
