import { shotPresentation } from "./shot-presentation.ts";
import type React from "react";
import { useLayoutEffect, useRef } from "react";
import { StoryboardShot } from "./storyboard-shot.tsx";
import { ChevronRight, Star } from "lucide-react";
import { cn } from "cn";
import { useBoundReferences } from "@/components/canvas/hooks/use-bound-references";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { GenerationResultEmpty } from "@/components/canvas/runtime/components/generation/workspace/generation-result-empty";
import { GenerationPlaceholder } from "@/components/generation/generation-placeholder";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import { canvasThemes } from "../runtime/lib/theme.ts";
import type { CanvasNodeData, CanvasNodeText } from "../types/canvas.ts";
import { RichTextInput } from "../runtime/components/editor/rich-text/rich-text-input.tsx";
import { RichTextContent } from "../runtime/components/editor/rich-text/rich-text-content.tsx";
import { documentText } from "../runtime/components/editor/lib/rich-text-document.ts";
import {
  BatchFrame,
  batchResultStyle,
  NODE_SELECTION_BLUE,
  type NodeContentRendererProps,
} from "./canvas-node-batch-frame.tsx";

export function TextContent({
  readOnly,
  acceptContent,
  collaboration,
  node,
  theme,
  isEditingContent,
  textareaRef,
  mentionReferences,
  batchExpanded,
  onContentChange,
  onStartEditing,
  onStopEditing,
  onToggleBatch,
  onSetBatchPrimary,
}: NodeContentRendererProps) {
  const fontSize = node.metadata?.fontSize || 13;
  const textStyle = {
    fontSize: `${fontSize}px`,
    lineHeight: `${Math.max(22, Math.round(fontSize * (22 / 14)))}px`,
    color: theme.node.text,
    boxSizing: "border-box",
  } as React.CSSProperties;
  const texts = node.metadata?.texts || [];
  const batchCount = texts.length;
  const isBatchRoot = batchCount > 1;
  const primaryTextId = node.metadata?.primaryTextId || texts[0]?.id;
  const primaryText = texts.find((text) => text.id === primaryTextId);
  const content = primaryText?.content || node.metadata?.content || "";
  const paddingClass = isBatchRoot ? "px-6 pb-5 pt-14" : "px-6 py-5";

  const boundReferences = useBoundReferences(node);
  const shot = !isBatchRoot && !isEditingContent && shotPresentation(node);
  const preview = useRef<HTMLDivElement>(null);
  const previous = useRef<{ id: string; text: string } | null>(null);
  const followEnd = useRef(true);
  // A continuation appends a paragraph to a mounted manuscript. Follow its
  // end in this preview only, never move keyboard focus or the canvas camera.
  useLayoutEffect(() => {
    const element = preview.current;
    const last = previous.current;
    if (!element || isBatchRoot || readOnly) {
      previous.current = null;
      followEnd.current = true;
      return;
    }
    if (last?.id !== node.id || !content.startsWith(last.text + "\n\n")) {
      followEnd.current = true;
    } else if (followEnd.current) {
      element.scrollTop = element.scrollHeight;
    }
    previous.current = { id: node.id, text: content };
  }, [node.id, content, isBatchRoot, isEditingContent, readOnly, shot]);

  if (shot && content)
    return (
      <StoryboardShot
        key={node.id}
        view={shot}
        content={content}
        onEdit={readOnly ? undefined : onStartEditing}
      />
    );
  return (
    <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
      {batchExpanded
        ? texts
            .filter((text) => text.id !== primaryTextId)
            .map((text, index) => (
              <ExpandedTextCard
                key={text.id}
                node={node}
                text={text}
                index={index}
                onSetPrimary={() => onSetBatchPrimary?.(text.id)}
              />
            ))
        : null}
      <div className="flex h-full w-full flex-col overflow-hidden rounded-xl">
        {isEditingContent ? (
          <RichTextInput
            acceptDocument={
              acceptContent
                ? (document) =>
                    acceptContent(documentText(document.content), document)
                : undefined
            }
            disabled={readOnly}
            collaboration={collaboration}
            rootRef={textareaRef}
            aria-label="文本节点内容"
            className="h-full w-full"
            style={textStyle}
            value={content}
            document={primaryText?.richText ?? node.metadata?.richText}
            documentMode
            documentExport="markdown"
            floatingToolbar
            documentTitle={node.title}
            autoFocus
            references={[
              ...mentionReferences.filter((reference) => reference.active),
              ...boundReferences,
            ]}
            onChange={(value, document) =>
              onContentChange(node.id, value, document)
            }
            onEscape={onStopEditing}
          />
        ) : content ? (
          <div
            className={cn(
              "thin-scrollbar block h-full w-full overflow-y-auto bg-transparent font-sans break-words whitespace-pre-wrap",
              // The browser stops checking the viewport's touch-action at
              // this scroll container. Keep preview drags with the SDK.
              !readOnly && "touch-none",
              paddingClass,
            )}
            data-canvas-wheel-scroll
            ref={preview}
            onScroll={({ currentTarget: element }) => {
              followEnd.current =
                element.scrollHeight -
                  element.clientHeight -
                  element.scrollTop <=
                2;
            }}
            style={textStyle}
            onWheel={(event) => event.stopPropagation()}
          >
            <RichTextContent
              value={content}
              document={primaryText?.richText ?? node.metadata?.richText}
              references={[...mentionReferences, ...boundReferences]}
            />
          </div>
        ) : primaryText ? (
          <TextSlotStatus text={primaryText} />
        ) : (
          <Empty
            aria-label="空文本节点"
            className="items-start justify-start border-0 px-6 py-5 text-start md:px-6 md:py-5"
          >
            <EmptyDescription className="canvas-empty-text">
              {readOnly ? "暂无文本" : "双击编辑文本"}
            </EmptyDescription>
          </Empty>
        )}
      </div>
      {isBatchRoot ? (
        <Button
          variant="outline"
          type="button"
          className="absolute top-2.5 right-2.5 z-30 flex h-8 items-center justify-center gap-1.5 border px-3 backdrop-blur-md transition motion-safe:hover:scale-[1.02]"
          aria-label={batchExpanded ? "备选文本已展开" : "备选文本已收起"}
          onClick={(event) => {
            event.stopPropagation();
            onToggleBatch?.();
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="leading-none">{`${batchCount} 条`}</span>
          <ChevronRight
            className={cn(
              "size-3.5 opacity-80 transition-transform",
              batchExpanded ? "rotate-90" : "",
            )}
          />
        </Button>
      ) : null}
    </BatchFrame>
  );
}

function ExpandedTextCard({
  node,
  text,
  index,
  onSetPrimary,
}: {
  node: CanvasNodeData;
  text: CanvasNodeText;
  index: number;
  onSetPrimary: () => void;
}) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  const count = node.metadata?.texts?.length || 0;

  return (
    <div
      className="canvas-batch-result absolute z-20 overflow-hidden rounded-xl border shadow-[0_18px_50px_var(--canvas-shadow-soft)]"
      style={{
        ...batchResultStyle(node, count, index),
        background: theme.node.panel,
        borderColor: theme.node.stroke,
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {text.content ? (
        <>
          <div
            className="thin-scrollbar h-full overflow-y-auto px-4 pt-14 pb-4 font-sans text-sm leading-6 break-words whitespace-pre-wrap"
            style={{ color: theme.node.text }}
            onWheel={(event) => event.stopPropagation()}
          >
            {text.content}
          </div>
          <Button
            variant="ghost"
            type="button"
            className="pointer-events-none absolute top-2.5 right-2.5 z-30 flex h-8 items-center gap-1.5 px-2.5 opacity-0 transition duration-150 group-hover/node:pointer-events-auto group-hover/node:opacity-100"
            onClick={(event) => (event.stopPropagation(), onSetPrimary())}
          >
            <Star style={{ color: NODE_SELECTION_BLUE }} />
            {"设为主文本"}
          </Button>
        </>
      ) : (
        <TextSlotStatus text={text} />
      )}
    </div>
  );
}

function TextSlotStatus({ text }: { text: CanvasNodeText }) {
  const loading = text.status === "loading";
  if (!loading) return <GenerationResultEmpty kind="text" />;
  return <GenerationPlaceholder />;
}
