import { CanvasPluginActions } from "./canvas-plugin-actions";
import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import { useCreationDefinitions } from "./canvas-creation-catalog.ts";
import { useRef } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";

import type { VideoFramePosition } from "../lib/canvas-video-frame.ts";
import type { ContextMenuState } from "../types/canvas.ts";

export function CanvasNodeContextMenu({
  menu,
  showPluginCommands,
  canCaptureVideoFrame,
  frozen = false,
  canUndo = false,
  canRedo = false,
  onCopy,
  onViewReferences,
  onTransfer,
  onBrowseAssets,
  onUpload,
  onPopulateNode,
  canDownload,
  onDownload,
  onPaste,
  onUndo,
  onRedo,
  onCreate,
  canGroup,
  canUngroup,
  onClose,
  onCaptureVideoFrame,
  onDuplicate,
  onGroup,
  onUngroup,
  onDelete,
  onEditConnection,
}: {
  menu: ContextMenuState;
  showPluginCommands?: boolean;
  canCaptureVideoFrame: boolean;
  frozen?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  onCopy?: () => void;
  onViewReferences?: (id: string) => void;
  onTransfer?: () => void;
  onBrowseAssets?: () => void;
  onUpload?: () => void;
  onPopulateNode?: () => void;
  canDownload?: boolean;
  onDownload?: () => void;
  onPaste?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onCreate?: (type: string) => void;
  canGroup?: boolean;
  canUngroup?: boolean;
  onClose: () => void;
  onCaptureVideoFrame: (position: VideoFramePosition) => void;
  onDuplicate: () => void;
  onGroup?: () => void;
  onUngroup?: () => void;
  onDelete: () => void;
  onEditConnection?: () => void;
}) {
  const previewOnly = useCanvasPreviewOnly();
  const definitions = useCreationDefinitions();
  const focusReferenceFilter = useRef(false);
  return (
    <DropdownMenu
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DropdownMenuTrigger asChild>
        <span className="fixed size-px" style={{ left: menu.x, top: menu.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label="画布上下文菜单"
        className="canvas-context-menu"
        collisionPadding={8}
        onPointerDown={(event) => event.stopPropagation()}
        align="start"
        sideOffset={0}
        data-canvas-no-zoom
        onMouseDown={(event) => event.stopPropagation()}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (focusReferenceFilter.current
            ? document.querySelector<HTMLElement>(
                "[data-canvas-clear-reference]",
              )
            : document.querySelector<HTMLElement>("[data-canvas-viewport]")
          )?.focus({ preventScroll: true });
        }}
      >
        <DropdownMenuGroup>
          {menu.type === "canvas" && onCreate ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={frozen}>
                新建节点
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent
                  className="canvas-context-menu"
                  collisionPadding={8}
                  data-canvas-no-zoom
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <DropdownMenuGroup>
                    {definitions.map(({ type, title, icon }) => (
                      <DropdownMenuItem
                        key={type}
                        disabled={frozen}
                        onSelect={() => onCreate(type)}
                      >
                        {icon}
                        {title}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          ) : null}
          {menu.type === "canvas" && onBrowseAssets ? (
            <DropdownMenuItem disabled={frozen} onSelect={onBrowseAssets}>
              从资产库选择
            </DropdownMenuItem>
          ) : null}
          {menu.type === "canvas" && onUpload ? (
            <DropdownMenuItem disabled={frozen} onSelect={onUpload}>
              本地上传
            </DropdownMenuItem>
          ) : null}
          {menu.type === "node" && onPopulateNode && (
            <DropdownMenuItem disabled={frozen} onSelect={onPopulateNode}>
              添加素材
            </DropdownMenuItem>
          )}
          {!previewOnly && menu.type === "node" && onCopy ? (
            <DropdownMenuItem onSelect={onCopy}>
              复制<DropdownMenuShortcut>⌘C</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : null}
          {menu.type === "node" ? (
            <DropdownMenuItem disabled={frozen} onSelect={onDuplicate}>
              复制副本<DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : null}
          {menu.type !== "connection" && onPaste ? (
            <DropdownMenuItem disabled={frozen} onSelect={onPaste}>
              粘贴<DropdownMenuShortcut>⌘V</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : null}
          {menu.type === "node" && onViewReferences ? (
            <DropdownMenuItem
              onSelect={() => {
                focusReferenceFilter.current = true;
                onViewReferences(menu.nodeId);
              }}
            >
              查看引用节点
            </DropdownMenuItem>
          ) : null}
          {!previewOnly && menu.type === "node" && onTransfer ? (
            <DropdownMenuItem onSelect={onTransfer}>
              保存到其他画布
            </DropdownMenuItem>
          ) : null}
          {!previewOnly && menu.type === "node" && onDownload ? (
            <DropdownMenuItem disabled={!canDownload} onSelect={onDownload}>
              下载
            </DropdownMenuItem>
          ) : null}
          {menu.type === "connection" && onEditConnection ? (
            <DropdownMenuItem disabled={frozen} onSelect={onEditConnection}>
              调整引用
            </DropdownMenuItem>
          ) : null}
          {canCaptureVideoFrame ? (
            <>
              <DropdownMenuItem
                disabled={frozen}
                onSelect={() => onCaptureVideoFrame("first")}
              >
                截取首帧
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={frozen}
                onSelect={() => onCaptureVideoFrame("last")}
              >
                截取尾帧
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={frozen}
                onSelect={() => onCaptureVideoFrame("current")}
              >
                截取当前帧
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          {menu.type === "node" && canGroup ? (
            <DropdownMenuItem disabled={frozen} onSelect={onGroup}>
              打组
            </DropdownMenuItem>
          ) : null}
          {menu.type === "node" && canUngroup ? (
            <DropdownMenuItem disabled={frozen} onSelect={() => onUngroup?.()}>
              解散组
            </DropdownMenuItem>
          ) : null}
          {showPluginCommands && <CanvasPluginActions surface="context" />}
          {menu.type !== "connection" ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={frozen || !canRedo} onSelect={onRedo}>
                重做<DropdownMenuShortcut>⇧⌘Z</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={frozen || !canUndo} onSelect={onUndo}>
                撤销<DropdownMenuShortcut>⌘Z</DropdownMenuShortcut>
              </DropdownMenuItem>
            </>
          ) : null}
          {menu.type !== "canvas" ? (
            <DropdownMenuItem
              disabled={frozen}
              variant="destructive"
              onSelect={onDelete}
            >
              删除<DropdownMenuShortcut>⌫</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
