"use client";
/* eslint-disable @next/next/no-img-element -- These are authorized short-lived canvas media previews. */
import { Typeset } from "@/components/ui/typeset";
import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import {
  CanvasLayoutMenu,
  type CanvasLayoutMode,
} from "../controls/canvas-layout-menu.tsx";
import { Toolbar } from "@/components/ui/toolbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Download, Layers, LayoutGrid, Palette, Ungroup } from "lucide-react";
import type { CanvasNodeData, ViewportTransform } from "../types/canvas.ts";
import {
  containerKind,
  type ContainerBackground,
} from "../lib/canvas-containers.ts";
import { canvasTextBackgrounds } from "../lib/canvas-text-background.ts";
import { RichTextContent } from "../runtime/components/editor/rich-text/rich-text-content.tsx";
import { canvasNodeTypeLabel } from "../search/canvas-node-search-state.ts";

export function CanvasStackCard({
  members,
  onOpen,
}: {
  members: CanvasNodeData[];
  onOpen: () => void;
}) {
  return (
    <div
      className="relative flex h-full flex-col items-center justify-center gap-3 p-6"
      data-canvas-no-zoom
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="relative h-24 w-4/5" aria-hidden>
        {members
          .slice(0, 3)
          .reverse()
          .map((node, index) => (
            <div
              key={node.id}
              className="absolute inset-0 overflow-hidden rounded-xl border bg-card p-3 shadow-sm"
              style={{
                transform: `translate(${index * 5}px,${index * -5}px) rotate(${(index - 1) * 3}deg)`,
              }}
            >
              {node.type === "image" && node.metadata?.content ? (
                <img
                  src={node.metadata.content}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <Typeset className="line-clamp-3 text-xs whitespace-pre-wrap">
                  {node.metadata?.content && node.type === "text"
                    ? node.metadata.content
                    : node.title}
                </Typeset>
              )}
            </div>
          ))}
      </div>
      <Typeset as="span" variant="body">
        堆叠 · {members.length} 个节点
      </Typeset>
      <Button
        variant="secondary"
        size="sm"
        onClick={onOpen}
        aria-label="打开堆叠画廊"
      >
        <Layers className="size-4" />
        打开画廊
      </Button>
    </div>
  );
}
function MemberContent({ node }: { node: CanvasNodeData }) {
  const source = node.metadata?.content;
  if (node.type === "text")
    return node.metadata?.richText ? (
      <RichTextContent value={source ?? ""} document={node.metadata.richText} />
    ) : (
      <Typeset className="whitespace-pre-wrap">{source ?? ""}</Typeset>
    );
  if (source && node.type === "image")
    return (
      <img
        src={source}
        alt={node.title}
        className="max-h-[60vh] w-full object-contain"
      />
    );
  if (source && node.type === "video")
    return (
      <video
        src={source}
        controls
        playsInline
        className="max-h-[60vh] w-full"
      />
    );
  if (source && node.type === "audio")
    return <audio src={source} controls className="w-full" />;
  return (
    <Typeset variant="muted">
      {canvasNodeTypeLabel(node.type, node)} ·{" "}
      {source ? "请在对应编辑器查看完整内容" : "暂无可预览内容"}
    </Typeset>
  );
}
export function CanvasStackGallery({
  container,
  members,
  onClose,
  scale = 0.6,
}: {
  container: CanvasNodeData | null;
  members: CanvasNodeData[];
  onClose: () => void;
  scale?: number;
}) {
  return (
    <Dialog
      open={!!container}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="top-0 left-0 h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 overflow-y-auto rounded-none sm:max-w-none"
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>
            {container?.title} · {members.length} 个节点
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-h-full flex-wrap content-center items-center justify-center gap-8 p-10">
          {members.map((node) => (
            <section
              key={node.id}
              aria-label={`${canvasNodeTypeLabel(node.type, node)}：${node.title}`}
              className="min-w-0 shrink-0"
              style={{
                width: Math.max(160, Math.min(node.width * scale, 480)),
              }}
            >
              <Typeset as="h3" variant="label" className="mb-4">
                {node.title}
              </Typeset>
              <div
                className="overflow-auto rounded-xl border bg-card p-4"
                style={{
                  minHeight: Math.max(160, Math.min(node.height * scale, 480)),
                }}
              >
                <MemberContent node={node} />
              </div>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
export function CanvasContainerToolbar({
  node,
  members,
  viewport,
  readOnly,
  onRelease,
  onLayout,
  onBackground,
  onDownload,
}: {
  node: CanvasNodeData;
  members: CanvasNodeData[];
  viewport: ViewportTransform;
  readOnly: boolean;
  onRelease: () => void;
  onLayout: (mode: CanvasLayoutMode) => void;
  onBackground: (value: ContainerBackground) => void;
  onDownload: () => void;
}) {
  const previewOnly = useCanvasPreviewOnly();
  const stack = containerKind(node) === "stack";
  const background = node.serviceData?.config?.container?.background ?? "none";
  return (
    <Toolbar
      role="toolbar"
      aria-label={stack ? "堆叠操作" : "组操作"}
      className="absolute left-1/2 z-[70] flex -translate-x-1/2 flex-wrap items-center gap-1 rounded-xl border bg-popover p-2 shadow-lg"
      style={{
        top: Math.max(116, viewport.y + node.position.y * viewport.k - 64),
      }}
      data-canvas-no-zoom
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <Typeset as="span" variant="body" className="px-2">
        {members.length} 个节点
      </Typeset>
      <Button
        variant="ghost"
        size="sm"
        data-size="toolbar"
        disabled={readOnly}
        onClick={onRelease}
      >
        <Ungroup className="size-4" />
        {stack ? "解除堆叠" : "解除编组"}
      </Button>
      {!stack && (
        <>
          <CanvasLayoutMenu onLayout={onLayout}>
            <Button
              variant="ghost"
              size="sm"
              data-size="toolbar"
              disabled={readOnly || members.length < 2}
            >
              <LayoutGrid className="size-4" />
              布局
            </Button>
          </CanvasLayoutMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                data-size="toolbar"
                disabled={readOnly}
              >
                <Palette className="size-4" />
                背景色
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              data-canvas-no-zoom
              onMouseDown={(e) => e.stopPropagation()}
            >
              <DropdownMenuGroup>
                {canvasTextBackgrounds.map((color) => {
                  const value =
                    color.value === "default" ? "none" : color.value;
                  return (
                    <DropdownMenuItem
                      key={value}
                      onSelect={() => onBackground(value)}
                    >
                      <span
                        className="size-4 rounded-full border"
                        style={{
                          background:
                            color.value === "default"
                              ? "transparent"
                              : color.color,
                        }}
                      />
                      {color.label}
                      {background === value ? " ✓" : ""}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      {!previewOnly && (
        <Button
          variant="ghost"
          size="sm"
          data-size="toolbar"
          onClick={onDownload}
        >
          <Download className="size-4" />
          下载
        </Button>
      )}
    </Toolbar>
  );
}
