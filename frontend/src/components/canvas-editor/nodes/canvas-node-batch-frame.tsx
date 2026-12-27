import type { ReactNode } from "react";
import type React from "react";
import { canvasThemes } from "../runtime/lib/theme.ts";
import type { CanvasResourceReference } from "../lib/canvas-resource-references.ts";
import type { CanvasNodeData } from "../types/canvas.ts";
import type { CanvasNodeContext } from "../types/canvas-plugin.ts";
import type { RichTextDocument } from "../runtime/components/editor/types/rich-text.ts";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";

export const NODE_SELECTION_BLUE = "var(--ring)";

export type NodeContentRendererProps = {
  readOnly?: boolean;
  acceptContent?: (value: string, document: RichTextDocument) => boolean;
  collaboration?: import("@glowloom/canvas").NodeTextBinding;
  node: CanvasNodeData;
  theme: (typeof canvasThemes)[keyof typeof canvasThemes];
  isEditingContent: boolean;
  textareaRef: React.RefObject<HTMLDivElement | null>;
  isBatchRoot: boolean;
  batchCount: number;
  batchExpanded: boolean;
  scale: number;
  renderNodeContent?: (node: CanvasNodeData) => ReactNode;
  pluginContext?: CanvasNodeContext | null;
  onContentChange: (
    nodeId: string,
    content: string,
    document?: RichTextDocument,
  ) => void;
  onStopEditing: () => void;
  onStartEditing?: () => void;
  mentionReferences: CanvasResourceReference[];
  onRetry?: (node: CanvasNodeData) => void;
  onToggleBatch?: () => void;
  onSetBatchPrimary?: (itemId: string) => void;
  onDuplicateBatchImage?: (imageId: string) => void;
  onDownloadBatchImage?: (imageId: string) => void;
  onRetryBatchImage?: (imageId: string) => void;
  onDeleteBatchImage?: (imageId: string) => void;
  onViewBatchImage?: (imageId: string) => void;
  groupChildCount: number;
};

/** Leave the first slot in the last row for the primary result. */
export function batchResultStyle(
  { width, height }: Pick<CanvasNodeData, "width" | "height">,
  count: number,
  index: number,
) {
  const columns = Math.max(1, Math.min(count, 4));
  const lastRow = Math.ceil(count / columns) - 1;
  const slot = index >= lastRow * columns ? index + 1 : index;
  return {
    width,
    height,
    left: (slot % columns) * (width + 18),
    top: (Math.floor(slot / columns) - lastRow) * (height + 18),
    "--batch-delay": `${Math.min(index, 4) * 24}ms`,
  } satisfies React.CSSProperties & { "--batch-delay": string };
}

export function BatchFrame({
  batchCount,
  batchExpanded,
  children,
}: {
  batchCount: number;
  batchExpanded: boolean;
  children: ReactNode;
}) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  const isBatchRoot = batchCount > 1;
  return (
    <div className="group/batch relative h-full w-full overflow-visible">
      {isBatchRoot ? (
        <div className="pointer-events-none absolute inset-0 overflow-visible">
          {Array.from({ length: Math.min(batchCount - 1, 3) }).map(
            (_, index) => (
              <div
                key={index}
                className="absolute rounded-[inherit] border shadow-card transition-[opacity,translate] duration-(--ui-motion-duration-layout) motion-safe:group-hover/batch:translate-x-1"
                style={{
                  inset: 0,
                  background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                  borderColor: theme.node.stroke,
                  opacity: batchExpanded ? 0 : 1,
                  transform: `translate(${10 + index * 6}px, ${4 + index * 3}px) rotate(${1.5 + index}deg)`,
                  zIndex: -index - 1,
                }}
              />
            ),
          )}
        </div>
      ) : null}
      {children}
    </div>
  );
}
