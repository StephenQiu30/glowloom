"use client";

import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import { Toolbar } from "@/components/ui/toolbar";
import {
  canvasHeaderInset,
  nodeActionOffsets,
  nodeToolbarTop,
} from "../lib/canvas-work-area.ts";
import { useRef, useState } from "react";
import { Download, Maximize2 } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RichTextInput } from "../runtime/components/editor/rich-text/rich-text-input.tsx";
import {
  textToDocument,
  documentText,
} from "../runtime/components/editor/lib/rich-text-document.ts";
import { canvasTextBackgrounds } from "../lib/canvas-text-background.ts";
import type {
  CanvasNodeData,
  CanvasNodeMetadata,
  ViewportTransform,
} from "../types/canvas.ts";
import type { RichTextDocument } from "../runtime/components/editor/types/rich-text.ts";
import type { NodeTextBinding } from "@glowloom/canvas/model";
import { useBoundReferences } from "@/components/canvas/hooks/use-bound-references";

export function CanvasTextActions({
  node,
  viewport,
  canvasSize,
  readOnly,
  collaboration,
  onBackgroundChange,
  onContentChange,
  acceptContent,
}: {
  node: CanvasNodeData;
  viewport: ViewportTransform;
  canvasSize: { width: number; height: number };
  readOnly?: boolean;
  collaboration?: NodeTextBinding;
  onBackgroundChange: (
    color: NonNullable<CanvasNodeMetadata["textBackground"]>,
  ) => void;
  onContentChange: (value: string, document: RichTextDocument) => void;
  acceptContent: (value: string, document: RichTextDocument) => boolean;
}) {
  const previewOnly = useCanvasPreviewOnly();
  const [expanded, setExpanded] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const expandRef = useRef<HTMLButtonElement>(null);
  const references = useBoundReferences(node);
  const color =
    canvasTextBackgrounds.find(
      (item) => item.value === node.metadata?.textBackground,
    ) ?? canvasTextBackgrounds[0];
  const document = node.metadata?.richText ?? {
    schemaVersion: 1 as const,
    content: textToDocument(node.metadata?.content ?? ""),
  };
  // The narrow header wraps to two rows. Prefer a free side over covering the title.
  const x = viewport.x + node.position.x * viewport.k;
  const y = viewport.y + node.position.y * viewport.k;
  const right = x + node.width * viewport.k;
  const header = canvasHeaderInset(canvasSize.width);
  const center = (x + right) / 2;
  const side =
    right + 108 <= canvasSize.width - 92
      ? right + 108
      : x - 108 >= 148
        ? x - 108
        : undefined;
  const beside = y - 76 < header && side !== undefined;
  const left = Math.max(
    92,
    Math.min(beside ? side : center, canvasSize.width - 92),
  );
  const top = Math.max(
    header,
    Math.min(
      beside ? y : nodeToolbarTop(header, y, 76),
      canvasSize.height - 108,
    ),
  );

  return (
    <>
      <Toolbar
        role="toolbar"
        aria-label="文本选中操作"
        className="canvas-text-actions"
        style={{
          left,
          ...nodeActionOffsets(
            top,
            Math.max(
              header,
              Math.min(
                y + node.height * viewport.k + 12,
                canvasSize.height - 108,
              ),
            ),
          ),
        }}
        data-canvas-no-zoom
        data-canvas-text-action
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <DropdownMenu open={paletteOpen} onOpenChange={setPaletteOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              data-size="toolbar"
              variant="ghost"
              className="canvas-text-background-trigger"
              aria-label="背景色"
              disabled={readOnly}
            >
              <span
                aria-hidden="true"
                className="canvas-text-background-chip"
                style={{ background: color.color }}
              />
              背景色
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            aria-label="背景色"
            align="center"
            className="canvas-text-color-menu h-10 w-[214px] min-w-[214px] overflow-visible"
            data-canvas-no-zoom
            data-canvas-text-action
            onPointerDown={(event) => event.stopPropagation()}
          >
            <DropdownMenuRadioGroup
              value={color.value}
              className="canvas-text-color-options"
              onValueChange={(value) => {
                const choice = canvasTextBackgrounds.find(
                  (item) => item.value === value,
                );
                if (choice && !readOnly) onBackgroundChange(choice.value);
              }}
            >
              {canvasTextBackgrounds.map((choice) => (
                <DropdownMenuRadioItem
                  key={choice.value}
                  value={choice.value}
                  aria-label={choice.label}
                  className="canvas-text-color-option size-7 min-w-7 gap-0 p-[5px] focus:bg-transparent"
                >
                  <span
                    className="canvas-text-color-swatch"
                    aria-hidden="true"
                    style={{ background: choice.color }}
                  />
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="canvas-text-action-divider" aria-hidden="true" />
        <Button
          variant="ghost"
          size="icon"
          data-size="toolbar-icon"
          ref={expandRef}
          aria-label="全屏"
          aria-expanded={expanded}
          onClick={() => setExpanded(true)}
        >
          <Maximize2 />
        </Button>
        {!previewOnly && (
          <Button
            variant="ghost"
            size="icon"
            data-size="toolbar-icon"
            aria-label="下载文本"
            onClick={() => {
              void import("../runtime/components/editor/lib/rich-text-download.ts")
                .then(({ downloadRichTextMarkdown }) =>
                  downloadRichTextMarkdown(document, node.title, references),
                )
                .catch(() => toast.error("文本下载失败，请重试"));
            }}
          >
            <Download />
          </Button>
        )}
      </Toolbar>
      {expanded && (
        <div className="hidden">
          <RichTextInput
            collaboration={collaboration}
            documentMode
            documentExport="markdown"
            documentTitle={node.title}
            value={node.metadata?.content ?? ""}
            document={document}
            references={references}
            disabled={readOnly}
            aria-label="文本节点内容"
            onChange={onContentChange}
            acceptDocument={(next) =>
              !readOnly && acceptContent(documentText(next.content), next)
            }
            expandedView={{
              open: expanded,
              onOpenChange: setExpanded,
              onCloseAutoFocus: () => {
                const trigger = expandRef.current;
                if (trigger?.getAttribute("aria-expanded") === "false")
                  trigger.focus({ preventScroll: true });
              },
            }}
          />
        </div>
      )}
    </>
  );
}
