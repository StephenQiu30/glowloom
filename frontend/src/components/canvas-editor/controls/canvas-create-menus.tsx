import { Typeset } from "@/components/ui/typeset";
import { useRef, useState, type ReactNode } from "react";
import { assertCanvasSubjectSourcePreview } from "../lib/canvas-subject-connection-preview.ts";
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import {
  connectionDefinitions,
  dramaCreationOptions,
  useCreationDefinitions,
} from "./canvas-creation-catalog.ts";
import {
  type CanvasNodeTypeId,
  type ConnectionHandle,
  type CanvasNodeData,
  type Position,
} from "../types/canvas.ts";

import { supportsCanvasConnection } from "../lib/canvas-document-connections.ts";
import {
  assertCanvasDomainSources,
  isCanvasDomainTarget,
} from "../lib/canvas-domain-connection-preview.ts";

export type PendingConnectionCreate = {
  connection: ConnectionHandle;
  position: Position;
  placement?: "adjacent";
  sourceNodeIds?: string[];
};
export function ConnectionCreateMenu({
  pending,
  existingType,
  existingNode,
  existingNodes,
  resolveMedia = (node) => node,
  previewAudio,
  onCreate,
  onClose,
}: {
  pending: PendingConnectionCreate;
  existingType: string;
  existingNode?: CanvasNodeData;
  existingNodes?: CanvasNodeData[];
  resolveMedia?: (node: CanvasNodeData) => CanvasNodeData;
  previewAudio?: (
    sources: CanvasNodeData[],
    target?: CanvasNodeData,
  ) => unknown;
  onCreate: (type: CanvasNodeTypeId) => string | void;
  onClose: () => void;
}) {
  return (
    <CanvasCreateMenu
      title="添加节点"
      position={pending.position}
      onClose={onClose}
      options={connectionDefinitions.map((item) => {
        let domainReason: string | undefined;
        let supported =
          pending.connection.handleType === "source"
            ? (existingNodes?.length ? existingNodes : [existingNode]).every(
                (node) =>
                  supportsCanvasConnection(
                    node?.type ?? existingType,
                    item.type,
                    node,
                  ) &&
                  !(
                    (node?.type ?? existingType) === "text" &&
                    item.type === "audio"
                  ),
              )
            : supportsCanvasConnection(item.type, existingType);
        if (
          pending.connection.handleType === "source" &&
          isCanvasDomainTarget(item.type)
        ) {
          try {
            assertCanvasDomainSources(
              (existingNodes?.length
                ? existingNodes
                : existingNode
                  ? [existingNode]
                  : []
              ).map(resolveMedia),
              item.type,
            );
            if (item.type === "subject")
              assertCanvasSubjectSourcePreview(
                (existingNodes?.length
                  ? existingNodes
                  : existingNode
                    ? [existingNode]
                    : []
                ).map(resolveMedia),
              );
            supported = true;
          } catch (error) {
            supported = false;
            domainReason =
              error instanceof Error ? error.message : "素材尚未就绪";
          }
        }
        if (supported && previewAudio) {
          try {
            if (
              item.type === "audio" &&
              pending.connection.handleType === "source"
            )
              previewAudio(
                existingNodes?.length
                  ? existingNodes
                  : existingNode
                    ? [existingNode]
                    : [],
              );
            else if (
              existingType === "audio" &&
              pending.connection.handleType === "target" &&
              existingNode
            )
              previewAudio(
                [
                  {
                    id: "connection-preview",
                    type: item.type,
                    title: item.title,
                    position: { x: 0, y: 0 },
                  } as CanvasNodeData,
                ],
                existingNode,
              );
          } catch (error) {
            supported = false;
            domainReason =
              error instanceof Error ? error.message : "音频模型能力尚未就绪";
          }
        }
        const reason =
          domainReason ??
          (!supported
            ? existingType === "cinema_studio" && item.type === "video"
              ? "暂不支持这些设置的模型"
              : "无法连接这些节点"
            : undefined);
        return {
          ...item,
          disabled: !supported,
          reason,
          onSelect: () => onCreate(item.type),
        };
      })}
      reference
    />
  );
}

export function NodeCreateMenu({
  drama,
  position,
  onCreate,
  onClose,
}: {
  drama?: boolean;
  position: Position;
  onCreate: (type: string) => string | void;
  onClose: () => void;
}) {
  const definitions = useCreationDefinitions();
  return (
    <CanvasCreateMenu
      title="添加节点"
      position={position}
      onClose={onClose}
      options={[...(drama ? dramaCreationOptions : []), ...definitions].map(
        (def) => ({
          type: def.type,
          title: def.title,
          icon: def.icon,
          onSelect: () => onCreate(def.type),
        }),
      )}
    />
  );
}

function CanvasCreateMenu({
  title,
  position,
  onClose,
  options,
  reference,
}: {
  title: string;
  position: Position;
  onClose: () => void;
  reference?: boolean;
  options: {
    type: string;
    title: string;
    icon: ReactNode;
    onSelect: () => string | void;
    disabled?: boolean;
    reason?: string;
  }[];
}) {
  const command = useRef<HTMLDivElement>(null);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const createdNodeId = useRef<string | void>(undefined);
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverAnchor asChild>
        <span
          className="absolute"
          style={{ left: position.x, top: position.y }}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={0}
        collisionPadding={8}
        className="canvas-connection-create-menu gap-0 rounded-xl border-0 p-1 ring-0 data-open:animate-none data-closed:animate-none"
        data-keyboard-navigation={keyboardNavigation}
        onKeyDownCapture={(event) => {
          if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
            setKeyboardNavigation(true);
        }}
        onMouseMove={() => setKeyboardNavigation(false)}
        data-connection-create-menu={reference ? "" : undefined}
        data-canvas-no-zoom
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          document
            .querySelector<HTMLElement>(
              createdNodeId.current
                ? `[data-node-id="${CSS.escape(createdNodeId.current)}"]`
                : "[data-canvas-viewport]",
            )
            ?.focus({ preventScroll: true });
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          command.current?.focus();
        }}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="canvas-connection-create-heading">{title}</div>
        <Command
          ref={command}
          tabIndex={0}
          label={title}
          className="h-auto p-0"
          loop
        >
          <CommandList className="max-h-none">
            <CommandGroup className="p-0 [&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col [&_[cmdk-group-items]]:gap-1">
              {options.map((option) => (
                <CommandItem
                  key={option.type}
                  value={option.title}
                  className="canvas-connection-create-item h-9 min-h-9 gap-2 rounded-lg px-3 py-[9px] text-sm leading-[22px]"
                  title={option.reason}
                  disabled={option.disabled}
                  onSelect={() => {
                    createdNodeId.current = option.onSelect();
                  }}
                >
                  {option.icon}
                  <Typeset as="span">{option.title}</Typeset>
                  {option.reason ? (
                    <span className="sr-only">{option.reason}</span>
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
