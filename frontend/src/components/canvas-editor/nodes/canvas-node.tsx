import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import {
  generatorInsets,
  GENERATOR_GAP,
  nodeHeadingStyle,
} from "../lib/canvas-work-area.ts";
import {
  CanvasConnectionHandle,
  type CanvasConnectionActivation,
} from "./canvas-connection-handle.tsx";
import { containerKind } from "../lib/canvas-containers.ts";
import { canvasTextBackgrounds } from "../lib/canvas-text-background.ts";
import { canvasNodeAccessibility } from "../lib/canvas-node-accessibility.ts";
import { CanvasAudioPlayer } from "./canvas-audio-player.tsx";
import { CanvasVideoPlayer } from "./canvas-video-player.tsx";
import {
  CanvasColorTags,
  CanvasColorTagMarks,
} from "../controls/canvas-color-tags.tsx";
import type { CanvasColorTag } from "../lib/canvas-color-tags.ts";
import { canvasTextBackground } from "../lib/canvas-text-background.ts";
import { useBoundReferences } from "@/components/canvas/hooks/use-bound-references";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "cn";
import { isImeComposing } from "../runtime/lib/keyboard-event.ts";
import type { CanvasMediaDimensions } from "../hooks/use-canvas-media-size.ts";
import { PreviewImage } from "@/components/canvas/runtime/components/media/preview-image";
import { Button } from "@/components/ui/button";
import { GenerationResultEmpty } from "@/components/canvas/runtime/components/generation/workspace/generation-result-empty";
import { GenerationPlaceholder } from "@/components/generation/generation-placeholder";
import { Input } from "@/components/ui/input";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyDescription,
} from "@/components/ui/empty";
import {
  Popover,
  PopoverAnchor,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetHeader,
  SheetTitle,
  SheetContent,
} from "@/components/ui/sheet";

import {
  ChevronRight,
  Plus,
  Copy,
  Download,
  FileText,
  Group,
  Image as ImageIcon,
  Puzzle,
  RefreshCw,
  Star,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import React, {
  useCallback,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { cinemaIcons } from "../cinema-kit/cinema-icons.ts";
import { cinemaKinds } from "../cinema-kit/cinema-kit-model.ts";
import { canvasThemes } from "../runtime/lib/theme.ts";
import type { CanvasResourceReference } from "../lib/canvas-resource-references.ts";
import { getNodeDefinition, getNodeResizeRatio } from "../lib/node-registry.ts";
import { buildNodeContext } from "../lib/plugin-node-context.ts";
import { pickImageSource } from "@/components/canvas/runtime/lib/media/image-thumbnail";
import { formatBytes } from "@/components/canvas/runtime/lib/media/image-utils";
import {
  getImagePreviewRevision,
  previewUrlFor,
  subscribeImagePreviews,
} from "@/components/canvas/runtime/lib/media/image-storage";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import {
  CanvasNodeType,
  type CanvasNodeData,
  type CanvasNodeImage,
  type CanvasNodeText,
} from "../types/canvas.ts";
import type {
  CanvasOperationSlot,
  CanvasWriteBaseline,
} from "../types/canvas-document-integration.ts";
import type {
  CanvasNodeContext,
  CanvasPluginHost,
} from "../types/canvas-plugin.ts";
import { CanvasStickyNote } from "./canvas-sticky-note.tsx";
import {
  stickyNoteType,
  type NoteActor,
  type NoteSetting,
} from "../lib/canvas-sticky-note.ts";
import { RichTextInput } from "../runtime/components/editor/rich-text/rich-text-input.tsx";
import { documentText } from "../runtime/components/editor/lib/rich-text-document.ts";
import { RichTextContent } from "../runtime/components/editor/rich-text/rich-text-content.tsx";
import type { RichTextDocument } from "../runtime/components/editor/types/rich-text.ts";

import {
  canvasNodeResizeRect,
  resizeCanvasNode,
  type CanvasResizeHandle,
  type CanvasResizeRect,
} from "../lib/canvas-node-resize.ts";
import { getNodeSpec } from "../constants/canvas.ts";
const selectionBlue = "var(--ring)";

type CanvasNodeProps = {
  displayName?: string;
  headingObscured?: boolean;
  noteActor?: NoteActor;
  isSingleSelection?: boolean;
  onStickyNoteChange?: (nodeID: string, patch: NoteSetting) => void;
  readOnly?: boolean;
  acceptContent?: (
    value: string,
    document: RichTextDocument,
    nodeID: string,
  ) => boolean;
  collaboration?: import("@glowloom/canvas/model").NodeTextBinding;
  data: CanvasNodeData;
  scale: number;
  isSelected: boolean;
  isRelated: boolean;
  isFocusRelated: boolean;
  isConnectionTarget: boolean;
  isConnecting: boolean;
  referenceSelectionState?: "target" | "disabled" | "available";
  showPanel: boolean;
  isMobile?: boolean;
  panelBoundary?: HTMLElement | null;
  panelPortal?: HTMLElement | null;
  followNode?: boolean;
  panelSide?: "top" | "bottom";
  editInside?: boolean;
  panelPadding?: ReturnType<typeof generatorInsets>;
  compactPanel?: boolean;
  onPanelOpen?: (nodeId: string) => void;
  onTextEditExit?: (nodeId: string) => void;
  registerTextEditor?: (nodeId: string) => () => void;
  connectionTypes?: { input: boolean; output: boolean };
  showImageInfo: boolean;
  mentionReferences?: CanvasResourceReference[];
  pluginHost?: CanvasPluginHost;
  registryVersion?: number;
  renderPanel?: (node: CanvasNodeData) => ReactNode;
  onPanelClose?: (nodeId: string) => void;
  renderNodeContent?: (node: CanvasNodeData) => ReactNode;
  operationStatus?: CanvasOperationSlot | null;
  groupChildCount?: number;
  isGroupDropTarget?: boolean;
  batchExpanded?: boolean;
  onDragPointerDown: (event: React.PointerEvent, nodeId: string) => void;
  onDragMultiClick: (event: React.MouseEvent) => void;
  onSelectCapture?: (event: React.PointerEvent, nodeId: string) => void;
  onHoverStart: (nodeId: string) => void;
  onHoverEnd: (nodeId: string) => void;
  onConnectStart: (
    event: CanvasConnectionActivation,
    nodeId: string,
    handleType: "source" | "target",
  ) => void;
  onResizePointerDown: (
    event: React.PointerEvent<HTMLButtonElement>,
    nodeId: string,
    handle: CanvasResizeHandle,
  ) => void;
  onResize: (nodeId: string, rect: CanvasResizeRect) => void;
  onContentChange: (
    nodeId: string,
    content: string,
    document?: RichTextDocument,
  ) => void;
  onTitleChange: (
    nodeId: string,
    title: string,
    writeBase?: CanvasWriteBaseline,
  ) => void;
  getWriteBase?: () => CanvasWriteBaseline | undefined;
  onColorTagChange?: (nodeId: string, tag: CanvasColorTag | null) => void;
  onToggleBatch?: (nodeId: string) => void;
  onSetBatchPrimary?: (nodeId: string, itemId: string) => void;
  onDuplicateBatchImage?: (node: CanvasNodeData, imageId: string) => void;
  onDownloadBatchImage?: (node: CanvasNodeData, imageId: string) => void;
  onRetryBatchImage?: (node: CanvasNodeData, imageId: string) => void;
  onDeleteBatchImage?: (nodeId: string, imageId: string) => void;
  onRetry?: (node: CanvasNodeData) => void;
  onPreviewLoaded?: (
    nodeId: string,
    source: string,
    dimensions?: CanvasMediaDimensions,
  ) => void;
  onPreviewError?: (nodeId: string, source: string) => void;
  onViewImage?: (node: CanvasNodeData, imageId?: string) => void;
  onSelectReference?: (nodeId: string) => void;
  onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

type NodeContentRendererProps = {
  readOnly?: boolean;
  acceptContent?: (value: string, document: RichTextDocument) => boolean;
  collaboration?: import("@glowloom/canvas/model").NodeTextBinding;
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

function isNodePanelControl(
  node: HTMLElement | null,
  target: EventTarget | null,
) {
  return (
    (target instanceof Node && !!node?.contains(target)) ||
    (target instanceof Element &&
      !!target.closest(
        "[data-canvas-view-control], [data-canvas-text-action], [data-rich-text-floating], #canvas-conversation-panel, [data-canvas-reference-actions], [data-canvas-mention-menu], [data-canvas-conversation-trigger], #canvas-asset-panel, [data-canvas-side-panel-trigger]",
      ))
  );
}

export const CanvasNode = React.memo(function CanvasNode({
  readOnly = false,
  acceptContent: admitContent,
  collaboration,
  data,
  displayName,
  headingObscured,
  scale,
  isSelected,
  isFocusRelated,
  isConnectionTarget,
  isConnecting,
  referenceSelectionState,
  showPanel,
  isMobile = false,
  panelBoundary,
  panelPortal,
  followNode = false,
  panelSide = "bottom",
  editInside,
  panelPadding,
  compactPanel = false,
  onPanelOpen,
  onTextEditExit,
  registerTextEditor,
  connectionTypes,
  showImageInfo,
  mentionReferences = [],
  pluginHost,
  renderPanel,
  onPanelClose,
  renderNodeContent,
  operationStatus,
  groupChildCount = 0,
  isGroupDropTarget = false,
  batchExpanded = false,
  onDragPointerDown,
  onDragMultiClick,
  noteActor,
  isSingleSelection = true,
  onStickyNoteChange,
  onSelectCapture,
  onHoverStart,
  onHoverEnd,
  onConnectStart,
  onResizePointerDown,
  onResize,
  onContentChange,
  onTitleChange,
  getWriteBase,
  onColorTagChange,
  onToggleBatch,
  onSetBatchPrimary,
  onDuplicateBatchImage,
  onDownloadBatchImage,
  onRetryBatchImage,
  onDeleteBatchImage,
  onRetry,
  onPreviewLoaded,
  onPreviewError,
  onViewImage,
  onSelectReference,
  onContextMenu,
}: CanvasNodeProps) {
  const acceptContent = useMemo(
    () =>
      admitContent &&
      ((value: string, content: RichTextDocument) =>
        admitContent(value, content, data.id)),
    [admitContent, data.id],
  );
  const nodeElement = useRef<HTMLDivElement>(null);
  const restorePanelFocus = useRef(true);
  // Radix can finish dismissing the panel after the inline editor mounts.
  // Restoring focus to the card then steals the first key from that editor.
  const focusAfterPanel = () => {
    const node = nodeElement.current;
    if (
      !node ||
      node.dataset.nodeEditing === "true" ||
      node.contains(document.activeElement)
    )
      return;
    node.focus({ preventScroll: true });
  };
  const selectedForFocus = useRef(isSelected);
  useLayoutEffect(() => {
    selectedForFocus.current = isSelected;
  }, [isSelected]);
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  const [hovered, setHovered] = useState(false);
  const definition = getNodeDefinition(data.type);
  const pluginContext = useMemo<CanvasNodeContext | null>(
    () =>
      pluginHost
        ? buildNodeContext(pluginHost, data, theme, scale, isSelected)
        : null,
    [pluginHost, data, theme, scale, isSelected],
  );
  const [isEditingContent, setIsEditingContent] = useState(false);
  const [operationHeading, setOperationHeading] =
    useState<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    if (isEditingContent) return registerTextEditor?.(data.id);
  }, [isEditingContent, data.id, registerTextEditor]);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState({
    source: data.title,
    value: data.title || "",
  });
  if (!isEditingTitle && titleDraft.source !== data.title)
    setTitleDraft({ source: data.title, value: data.title || "" });
  const hasImageContent =
    data.type === CanvasNodeType.Image && Boolean(data.metadata?.content);
  const hasVideoContent =
    data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
  const isMedia =
    data.type === CanvasNodeType.Image ||
    data.type === CanvasNodeType.Video ||
    data.type === CanvasNodeType.Audio;
  const isGroup = data.type === CanvasNodeType.Group;
  const batchCount =
    data.type === CanvasNodeType.Image
      ? data.metadata?.images?.length || 0
      : data.type === CanvasNodeType.Text
        ? data.metadata?.texts?.length || 0
        : 0;
  const isBatchRoot = batchCount > 1;
  // Nodes with the interaction/move toggle ignore content pointer events in move mode and allow interaction in interactive mode.
  // forceInteractive states such as editing stay interactive, as do empty nodes so their upload and generation actions remain usable.
  const supportsInteractionToggle = Boolean(definition?.interactionToggle);
  const forceInteractive = supportsInteractionToggle
    ? Boolean(definition?.forceInteractive?.(data))
    : false;
  const contentInteractive =
    !supportsInteractionToggle || forceInteractive || !data.metadata?.content
      ? true
      : Boolean(data.metadata?.interactive);
  // Media selection stays neutral; blue is reserved for connection targets.
  const cinemaKind =
    data.type === "cinema_studio" &&
    cinemaKinds.find(
      (kind) => data.serviceData?.config?.cinema_kit?.[kind] !== undefined,
    );
  const CinemaIcon = cinemaKind ? cinemaIcons[cinemaKind] : null;
  const transparentBg = Boolean(definition?.transparentBackground);
  const isActive = isConnectionTarget || isSelected || isFocusRelated;
  const framed =
    isMedia ||
    data.type === CanvasNodeType.Text ||
    [
      "subject",
      "director",
      "cinema_studio",
      "layer_editor",
      "timeline",
      stickyNoteType,
    ].includes(data.type);
  const textareaRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleWriteBase = useRef<CanvasWriteBaseline | undefined>(undefined);
  const titleTouched = useRef(false);

  const beginTitleEditing = () => {
    titleWriteBase.current = getWriteBase?.();
    setTitleDraft({
      source: data.title,
      value: displayName || data.title || "",
    });
    titleTouched.current = false;
    setIsEditingTitle(true);
  };

  useEffect(() => {
    if (!isEditingTitle) return;
    titleInputRef.current?.focus();
    titleInputRef.current?.select();
  }, [isEditingTitle]);

  const finishTitleEditing = useCallback(() => {
    const title = titleDraft.value.trim() || data.title || "未命名节点";
    setTitleDraft({ source: data.title, value: title });
    setIsEditingTitle(false);
    if (titleTouched.current && title !== data.title && title !== displayName)
      onTitleChange(data.id, title, titleWriteBase.current);
    titleTouched.current = false;
  }, [
    data.id,
    data.title,
    displayName,
    onTitleChange,
    titleDraft.value,
    setTitleDraft,
    setIsEditingTitle,
  ]);

  useEffect(() => {
    if (!isEditingTitle) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && titleInputRef.current?.contains(target))
        return;
      finishTitleEditing();
    };
    window.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () =>
      window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
  }, [finishTitleEditing, isEditingTitle]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const handleWheel = (event: WheelEvent) => event.stopPropagation();
    textarea.addEventListener("wheel", handleWheel, { passive: false });
    return () => textarea.removeEventListener("wheel", handleWheel);
  }, [data.type, isEditingContent]);

  useEffect(() => {
    if (!isEditingContent) return;

    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        isEditingContent &&
        (textareaRef.current?.contains(target) ||
          (target instanceof Element &&
            target.closest(
              "[data-rich-text-floating], [data-slot='dialog-content']",
            )))
      )
        return;

      setIsEditingContent(false);
    };

    window.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () =>
      window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
  }, [isEditingContent]);

  const [sheetRequested, setSheetRequested] = useState(false);
  if (sheetRequested && !showPanel) setSheetRequested(false);
  const sheet = isMobile || compactPanel || sheetRequested;
  const panelOpen =
    showPanel &&
    !referenceSelectionState &&
    !isGroup &&
    (isMobile || !compactPanel || sheetRequested);
  const panelPresses = useRef<WeakSet<Event> | null>(null);
  useEffect(() => {
    if (!panelOpen || sheet) return;
    const doc = nodeElement.current?.ownerDocument;
    if (!doc) return;
    // Radix defers outside dismissal until click. A chip can unmount in that
    // click, so keep the original press without retaining its DOM target.
    const presses = new WeakSet<Event>();
    panelPresses.current = presses;
    const capture = (event: PointerEvent) => {
      if (isNodePanelControl(nodeElement.current, event.target))
        presses.add(event);
    };
    doc.addEventListener("pointerdown", capture, true);
    return () => {
      doc.removeEventListener("pointerdown", capture, true);
      panelPresses.current = null;
    };
  }, [panelOpen, sheet]);
  const descriptionID = useId();
  const accessibility = canvasNodeAccessibility(
    displayName ? { ...data, title: displayName } : data,
    {
      selected: isSelected,
      readOnly,
      editing: isEditingContent || isEditingTitle,
      reference: referenceSelectionState,
    },
  );
  return (
    <>
      <Popover
        open={panelOpen && !sheet}
        onOpenChange={(open) => {
          if (!open) onPanelClose?.(data.id);
        }}
      >
        <PopoverAnchor asChild>
          <div
            ref={nodeElement}
            role="group"
            aria-roledescription="画布节点"
            aria-label={accessibility.label}
            aria-describedby={descriptionID}
            onLoadCapture={(event) => {
              const target = event.target;
              if (target instanceof HTMLImageElement)
                onPreviewLoaded?.(data.id, target.currentSrc || target.src, {
                  width: target.naturalWidth,
                  height: target.naturalHeight,
                });
            }}
            onLoadedDataCapture={(event) => {
              const target = event.target;
              if (target instanceof HTMLMediaElement)
                onPreviewLoaded?.(
                  data.id,
                  target.currentSrc || target.src,
                  target instanceof HTMLVideoElement
                    ? { width: target.videoWidth, height: target.videoHeight }
                    : undefined,
                );
            }}
            onErrorCapture={(event) => {
              const media = event.target;
              if (
                media instanceof HTMLImageElement ||
                media instanceof HTMLMediaElement
              ) {
                const source = media.getAttribute("src");
                if (source) onPreviewError?.(data.id, source);
              }
            }}
            tabIndex={referenceSelectionState === "available" ? 0 : -1}
            onKeyDown={(event) => {
              if (
                referenceSelectionState !== "available" ||
                event.target !== event.currentTarget ||
                (event.key !== "Enter" && event.key !== " ") ||
                event.nativeEvent.isComposing
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) onSelectReference?.(data.id);
            }}
            data-node-id={data.id}
            data-node-type={data.type}
            data-node-selected={isSelected}
            data-subject-actions={
              data.type === "subject" &&
              isSelected &&
              isSingleSelection &&
              !referenceSelectionState
                ? ""
                : undefined
            }
            data-node-editing={isEditingContent}
            className={cn(
              "node-element group/node absolute flex flex-col select-none",
              isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10",
              referenceSelectionState === "available"
                ? "cursor-pointer"
                : referenceSelectionState
                  ? "cursor-not-allowed"
                  : "",
            )}
            style={
              {
                "--sticky-toolbar-scale":
                  data.type === stickyNoteType ? 1 / scale : undefined,
                "--canvas-subject-scale":
                  data.type === "subject" ? 1 / scale : undefined,
                "--canvas-node-indicator-width": `${1 / scale}px`,
                width: data.width,
                height: data.height,
                contain: "layout style",
              } as React.CSSProperties
            }
            onMouseEnter={() => {
              setHovered(true);
              onHoverStart(data.id);
            }}
            onMouseLeave={() => {
              setHovered(false);
              onHoverEnd(data.id);
            }}
            onPointerDownCapture={(event) => {
              if (!referenceSelectionState) onSelectCapture?.(event, data.id);
            }}
            onContextMenu={(event) => {
              if (referenceSelectionState) event.preventDefault();
              else onContextMenu(event, data.id);
            }}
          >
            <span id={descriptionID} className="sr-only">
              {accessibility.description}
            </span>
            {!referenceSelectionState && (
              <div
                className="canvas-node-heading absolute left-0 z-[65] flex items-center gap-2"
                data-obscured={
                  headingObscured && !isEditingTitle ? "" : undefined
                }
                style={nodeHeadingStyle(data.width, scale)}
                onMouseDown={onDragMultiClick}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  if (!isEditingTitle) onDragPointerDown(event, data.id);
                }}
              >
                {isEditingTitle ? (
                  <Input
                    aria-label="节点名称"
                    ref={titleInputRef}
                    value={titleDraft.value}
                    disabled={readOnly}
                    maxLength={64}
                    className="h-6 max-w-full border-0 border-b border-dashed px-0 outline-none"
                    onChange={(event) => {
                      setTitleDraft({
                        source: data.title,
                        value: event.target.value,
                      });
                      titleTouched.current = true;
                    }}
                    onBlur={finishTitleEditing}
                    onKeyDown={(event) => {
                      if (
                        event.nativeEvent.isComposing ||
                        event.keyCode === 229
                      )
                        return;
                      if (event.key !== "Enter" && event.key !== "Escape")
                        return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (event.key === "Enter") finishTitleEditing();
                      if (event.key === "Escape") {
                        titleTouched.current = false;
                        setTitleDraft({
                          source: data.title,
                          value: data.title || "",
                        });
                        setIsEditingTitle(false);
                      }
                    }}
                  />
                ) : (
                  <Button
                    variant="ghost"
                    type="button"
                    className="canvas-node-title min-w-0 justify-start px-0"
                    title="双击或按 Enter 修改节点名称"
                    onKeyDown={(event) => {
                      if (
                        !readOnly &&
                        (event.key === "Enter" || event.key === "F2")
                      ) {
                        event.preventDefault();
                        beginTitleEditing();
                      }
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      if (!readOnly) beginTitleEditing();
                    }}
                  >
                    {CinemaIcon ? (
                      <CinemaIcon />
                    ) : (
                      (definition?.icon ?? <FileText />)
                    )}
                    <span className="truncate">
                      {displayName || data.title || "未命名节点"}
                    </span>
                  </Button>
                )}
                <CanvasColorTagMarks tags={data.metadata?.colorTags} />
                {operationStatus && (
                  <span
                    ref={setOperationHeading}
                    className="pointer-events-none flex max-w-2/3 min-w-0 shrink-0 empty:hidden"
                  />
                )}
                <span className="flex-1" />
                {isSelected && onColorTagChange && (
                  <CanvasColorTags
                    nodes={[data]}
                    disabled={readOnly}
                    onChange={(tag) => onColorTagChange(data.id, tag)}
                  />
                )}
              </div>
            )}

            <Card
              className={cn(
                "canvas-node-body relative h-full w-full gap-0 overflow-visible py-0 ring-0",
                framed
                  ? "rounded-md border-0 shadow-none"
                  : "rounded-xl border",
              )}
              data-node-frame={framed ? "" : undefined}
              data-connection-target={isConnectionTarget ? "" : undefined}
              data-selection-frame={
                framed && isSelected && !isConnectionTarget ? "" : undefined
              }
              style={{
                background: isGroup
                  ? containerKind(data) === "stack"
                    ? "var(--card)"
                    : data.serviceData?.config?.container?.background &&
                        data.serviceData.config.container.background !== "none"
                      ? `color-mix(in srgb, ${canvasTextBackgrounds.find((color) => color.value === data.serviceData?.config?.container?.background)?.color ?? "transparent"} 14%, transparent)`
                      : "transparent"
                  : hasImageContent || hasVideoContent || transparentBg
                    ? "transparent"
                    : isMedia
                      ? "var(--canvas-media-surface, var(--card))"
                      : theme.node.fill,
                borderColor: isGroup
                  ? isGroupDropTarget || isActive
                    ? selectionBlue
                    : theme.node.stroke
                  : isConnectionTarget
                    ? selectionBlue
                    : isSelected
                      ? "var(--canvas-node-selection-stroke)"
                      : isFocusRelated
                        ? theme.node.muted
                        : transparentBg
                          ? "transparent"
                          : theme.node.stroke,
                borderStyle:
                  isGroup && containerKind(data) !== "stack"
                    ? "dashed"
                    : "solid",
                boxShadow: isGroupDropTarget
                  ? `0 0 0 2px color-mix(in srgb, ${selectionBlue} 40%, transparent), inset 0 0 0 999px color-mix(in srgb, ${selectionBlue} 6%, transparent)`
                  : isConnectionTarget
                    ? `0 0 0 1px ${selectionBlue}`
                    : undefined,
              }}
              onMouseDown={onDragMultiClick}
              onPointerDown={(event) => {
                if (!referenceSelectionState) {
                  if (
                    !(event.target instanceof Element) ||
                    event.target.closest("button")
                  )
                    return;
                  onDragPointerDown(event, data.id);
                } else if (
                  event.button === 0 &&
                  referenceSelectionState === "available"
                ) {
                  event.stopPropagation();
                  onSelectReference?.(data.id);
                }
              }}
              onDoubleClick={(event) => {
                if (referenceSelectionState) {
                  event.stopPropagation();
                  return;
                }
                if (!readOnly && definition?.onDoubleClick && pluginContext) {
                  if (definition.onDoubleClick(pluginContext))
                    event.stopPropagation();
                  return;
                }
                if (
                  isMobile &&
                  data.type === CanvasNodeType.Image &&
                  hasImageContent
                ) {
                  event.stopPropagation();
                  onViewImage?.(data);
                  return;
                }
                if (readOnly || data.type !== CanvasNodeType.Text) return;
                // Bubble to the canvas to center the card while entering text editing.
                onPanelClose?.(data.id);
                setIsEditingContent(true);
              }}
            >
              <div
                inert={Boolean(referenceSelectionState)}
                className={cn(
                  "relative flex h-full w-full items-center justify-center rounded-[inherit]",
                  isBatchRoot || data.type === "subject"
                    ? "overflow-visible"
                    : "overflow-hidden",
                )}
                style={
                  {
                    background: isGroup
                      ? "transparent"
                      : hasImageContent || hasVideoContent || transparentBg
                        ? "transparent"
                        : data.type === CanvasNodeType.Text
                          ? canvasTextBackground(data.metadata?.textBackground)
                          : framed
                            ? "var(--canvas-media-surface, var(--card))"
                            : theme.node.fill,
                    pointerEvents: contentInteractive ? undefined : "none",
                  } as React.CSSProperties
                }
              >
                {data.type === stickyNoteType ? (
                  <CanvasStickyNote
                    node={data}
                    actor={noteActor}
                    selected={
                      isSingleSelection &&
                      isSelected &&
                      !referenceSelectionState
                    }
                    readOnly={readOnly}
                    collaboration={collaboration}
                    change={(patch) => onStickyNoteChange?.(data.id, patch)}
                    onContentChange={(content, doc) =>
                      onContentChange(data.id, content, doc)
                    }
                    acceptContent={acceptContent}
                  />
                ) : (
                  <NodeContent
                    readOnly={readOnly}
                    acceptContent={acceptContent}
                    collaboration={collaboration}
                    node={data}
                    theme={theme}
                    isEditingContent={isEditingContent}
                    textareaRef={textareaRef}
                    isBatchRoot={isBatchRoot}
                    batchCount={batchCount}
                    batchExpanded={batchExpanded}
                    scale={scale}
                    renderNodeContent={renderNodeContent}
                    pluginContext={pluginContext}
                    mentionReferences={mentionReferences}
                    onContentChange={onContentChange}
                    onStopEditing={() => {
                      setIsEditingContent(false);
                      if (
                        isSingleSelection &&
                        isSelected &&
                        !isMobile &&
                        !compactPanel
                      )
                        onTextEditExit?.(data.id);
                    }}
                    onRetry={onRetry}
                    onToggleBatch={() => onToggleBatch?.(data.id)}
                    onSetBatchPrimary={(itemId) =>
                      onSetBatchPrimary?.(data.id, itemId)
                    }
                    onDuplicateBatchImage={(imageId) =>
                      onDuplicateBatchImage?.(data, imageId)
                    }
                    onDownloadBatchImage={(imageId) =>
                      onDownloadBatchImage?.(data, imageId)
                    }
                    onRetryBatchImage={(imageId) =>
                      onRetryBatchImage?.(data, imageId)
                    }
                    onDeleteBatchImage={(imageId) =>
                      onDeleteBatchImage?.(data.id, imageId)
                    }
                    onViewBatchImage={(imageId) => onViewImage?.(data, imageId)}
                    groupChildCount={groupChildCount}
                  />
                )}
                {operationStatus && (
                  <div
                    data-canvas-operation
                    className="pointer-events-none absolute inset-0 rounded-[inherit]"
                  >
                    {operationStatus(
                      headingObscured || isEditingTitle
                        ? null
                        : operationHeading,
                    )}
                  </div>
                )}
              </div>

              {data.type === CanvasNodeType.Text &&
                !isEditingContent &&
                !readOnly &&
                !referenceSelectionState && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="编辑文本节点内容"
                    data-canvas-text-edit
                    className="pointer-events-none absolute inset-0 size-full opacity-0"
                    onClick={(event) => {
                      event.stopPropagation();
                      onPanelClose?.(data.id);
                      setIsEditingContent(true);
                    }}
                  />
                )}

              {showImageInfo && hasImageContent ? (
                <ImageInfoBar node={data} />
              ) : null}

              {referenceSelectionState &&
              (referenceSelectionState !== "available" || hovered) ? (
                <div
                  className="pointer-events-none absolute inset-0 z-[60] grid place-items-center rounded-[inherit]"
                  style={{
                    background: `color-mix(in srgb, ${theme.canvas.background} ${referenceSelectionState === "target" ? 78 : referenceSelectionState === "disabled" ? 60 : 34}%, transparent)`,
                    boxShadow:
                      referenceSelectionState === "available"
                        ? `inset 0 0 0 2px ${selectionBlue}`
                        : undefined,
                  }}
                >
                  {referenceSelectionState !== "disabled" ? (
                    <Badge variant="secondary">
                      {referenceSelectionState === "target"
                        ? "正在添加参考"
                        : "选择"}
                    </Badge>
                  ) : null}
                </div>
              ) : null}

              {!readOnly &&
              !referenceSelectionState &&
              (isSelected || isEditingContent) ? (
                <ResizeHandles
                  scale={scale}
                  onPointerDown={(event, handle) =>
                    onResizePointerDown(event, data.id, handle)
                  }
                  onKeyDown={(event, handle) => {
                    if (isImeComposing(event)) return;
                    const horizontal =
                      event.key === "ArrowLeft" || event.key === "ArrowRight";
                    const vertical =
                      event.key === "ArrowUp" || event.key === "ArrowDown";
                    const reset =
                      event.key === "Enter" && !handle.includes("-");
                    if (!horizontal && !vertical && !reset) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const step = event.shiftKey ? 10 : 1;
                    const defaults = getNodeSpec(data.type);
                    let dx = horizontal
                      ? event.key === "ArrowLeft"
                        ? -step
                        : step
                      : 0;
                    let dy = vertical
                      ? event.key === "ArrowUp"
                        ? -step
                        : step
                      : 0;
                    if (reset) {
                      dx =
                        (defaults.width - data.width) *
                        (handle === "left" ? -1 : 1);
                      dy =
                        (defaults.height - data.height) *
                        (handle === "top" ? -1 : 1);
                    }
                    const next = resizeCanvasNode(
                      canvasNodeResizeRect(data),
                      handle,
                      dx,
                      dy,
                      getNodeResizeRatio(data),
                    );
                    if (
                      next.width === data.width &&
                      next.height === data.height
                    )
                      return;
                    onResize(data.id, next);
                  }}
                />
              ) : null}
            </Card>

            {!referenceSelectionState &&
            !isGroup &&
            (connectionTypes?.input ?? true) ? (
              <CanvasConnectionHandle
                tap={isMobile}
                disabled={readOnly}
                scale={scale}
                side="left"
                visible={isSelected || (!isMobile && (hovered || isConnecting))}
                onActivate={(event) => onConnectStart(event, data.id, "target")}
              />
            ) : null}
            {!referenceSelectionState &&
            (connectionTypes?.output ??
              ((definition?.hasSourceHandle ?? true) &&
                data.type !== CanvasNodeType.Config)) ? (
              <CanvasConnectionHandle
                tap={isMobile}
                disabled={readOnly}
                scale={scale}
                side="right"
                visible={isSelected || (!isMobile && (hovered || isConnecting))}
                onActivate={(event) => onConnectStart(event, data.id, "source")}
              />
            ) : null}
            {sheet &&
              isSelected &&
              !isConnecting &&
              onPanelOpen &&
              !panelOpen && (
                <Button
                  variant="outline"
                  size="lg"
                  className={cn(
                    "absolute left-1/2 min-h-11 -translate-x-1/2",
                    editInside
                      ? "bottom-0 origin-bottom"
                      : "top-full origin-top",
                  )}
                  style={{ scale: 1 / scale, marginBlock: 8 / scale }}
                  data-canvas-no-pan
                  onClick={() => {
                    setSheetRequested(true);
                    onPanelOpen(data.id);
                  }}
                >
                  编辑
                </Button>
              )}
          </div>
        </PopoverAnchor>
        {renderPanel && !isGroup && !sheet ? (
          <PopoverContent
            className="canvas-node-composer"
            side={panelSide}
            align="center"
            sideOffset={GENERATOR_GAP}
            portalContainer={panelPortal ?? panelBoundary ?? undefined}
            collisionBoundary={panelBoundary ?? undefined}
            collisionPadding={panelPadding ?? generatorInsets(768, true)}
            data-follow-node={followNode || undefined}
            avoidCollisions={!followNode}
            hideWhenDetached={!followNode}
            updatePositionStrategy="always"
            onEscapeKeyDown={(event) => {
              // Radix listens on the document before the title input. Let the
              // input discard its draft before any panel can restore focus.
              if (event.target === titleInputRef.current) {
                event.preventDefault();
                return;
              }
              if (isImeComposing(event)) event.preventDefault();
              event.stopPropagation();
            }}
            onOpenAutoFocus={(event) => {
              restorePanelFocus.current = true;
              event.preventDefault();
            }}
            onInteractOutside={(event) => {
              if (
                panelPresses.current?.has(event.detail.originalEvent) ||
                isNodePanelControl(nodeElement.current, event.target)
              ) {
                event.preventDefault();
                return;
              }
              restorePanelFocus.current = false;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (
                !isConnecting &&
                restorePanelFocus.current &&
                selectedForFocus.current
              )
                focusAfterPanel();
            }}
            data-canvas-no-zoom
          >
            {renderPanel(data)}
          </PopoverContent>
        ) : null}
      </Popover>
      {renderPanel && !isGroup && sheet ? (
        <Sheet
          open={panelOpen}
          onOpenChange={(open) => {
            if (!open) onPanelClose?.(data.id);
          }}
        >
          <SheetContent
            aria-describedby={undefined}
            side="bottom"
            className="canvas-node-sheet"
            onEscapeKeyDown={(event) => {
              if (isImeComposing(event)) event.preventDefault();
              event.stopPropagation();
            }}
            onPointerDownOutside={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest('[data-slot="sheet-overlay"]')
              ) {
                onPanelClose?.(data.id);
                return;
              }
              event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              focusAfterPanel();
            }}
            data-canvas-no-zoom
          >
            <SheetHeader className="shrink-0 pr-14">
              <SheetTitle className="truncate">
                {displayName || data.title} · 编辑
              </SheetTitle>
            </SheetHeader>
            <Separator />

            {renderPanel(data)}
          </SheetContent>
        </Sheet>
      ) : null}
    </>
  );
});

function NodeContent(props: NodeContentRendererProps) {
  if (props.renderNodeContent) {
    const content = props.renderNodeContent(props.node);
    if (content != null) return content;
  }
  if (props.isBatchRoot && props.node.type === CanvasNodeType.Image)
    return <ImageNodeContent {...props} />;
  if (
    props.node.type === CanvasNodeType.Text &&
    props.node.metadata?.texts?.length &&
    (props.node.metadata.status !== "error" ||
      props.node.metadata.texts.some((text) => text.content))
  )
    return <TextContent {...props} />;
  if (props.node.metadata?.status === "loading")
    return <GenerationPlaceholder />;
  if (props.node.metadata?.status === "error")
    return (
      <ErrorContent
        node={props.node}
        theme={props.theme}
        onRetry={props.onRetry}
      />
    );

  const Renderer = nodeContentRenderers[props.node.type as CanvasNodeType];
  if (Renderer) return <Renderer {...props} />;

  // Render plugin nodes with their registered renderer, or show the missing-plugin placeholder.
  const definition = getNodeDefinition(props.node.type);
  if (definition?.Content && props.pluginContext) {
    const PluginContent = definition.Content;
    return <PluginContent ctx={props.pluginContext} />;
  }
  return <MissingPluginContent theme={props.theme} type={props.node.type} />;
}

const nodeContentRenderers = {
  [CanvasNodeType.Text]: TextContent,
  [CanvasNodeType.Image]: ImageNodeContent,
  [CanvasNodeType.Config]: EmptyImageContent,
  [CanvasNodeType.Video]: VideoNodeContent,
  [CanvasNodeType.Audio]: AudioNodeContent,
  [CanvasNodeType.Group]: GroupNodeContent,
} satisfies Record<
  CanvasNodeType,
  (props: NodeContentRendererProps) => ReactNode
>;

function GroupNodeContent({
  node,
  theme,
  groupChildCount,
}: NodeContentRendererProps) {
  return (
    <div className="pointer-events-none flex h-full w-full p-3">
      <div
        className="flex h-7 max-w-full items-center gap-2 px-1 text-xs font-medium"
        style={{ color: theme.node.text }}
      >
        <Group
          className="size-3.5 shrink-0"
          style={{ color: theme.node.muted }}
        />
        <span className="truncate">{node.title || "组"}</span>
        <span
          className="shrink-0 text-xs font-normal"
          style={{ color: theme.node.muted }}
        >
          {`${groupChildCount} 个节点`}
        </span>
      </div>
    </div>
  );
}

function ErrorContent({
  node,
  onRetry,
}: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry">) {
  return (
    <GenerationResultEmpty
      kind={
        node.type === CanvasNodeType.Text
          ? "text"
          : node.type === CanvasNodeType.Video
            ? "video"
            : node.type === CanvasNodeType.Audio
              ? "audio"
              : "image"
      }
      onRetry={onRetry ? () => onRetry(node) : undefined}
    />
  );
}

function MissingPluginContent({
  theme,
  type,
}: Pick<NodeContentRendererProps, "theme"> & { type: string }) {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center"
      style={{ color: theme.node.placeholder }}
    >
      <Puzzle className="size-7 opacity-40" />
      <span className="text-sm">{"缺少插件"}</span>
      <span className="text-xs opacity-70">{`节点类型“${type}”的插件未安装或未启用`}</span>
    </div>
  );
}

function TextContent({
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
          className="absolute top-2.5 right-2.5 z-30 flex h-8 items-center justify-center gap-1.5 border px-3 backdrop-blur-md transition hover:scale-[1.02]"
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
  const columns = Math.min(count, 4);
  const rows = Math.ceil(count / columns);
  const rootSlot = (rows - 1) * columns;
  const slot = index >= rootSlot ? index + 1 : index;
  const x = (slot % columns) * (node.width + 18);
  const y = (Math.floor(slot / columns) - rows + 1) * (node.height + 18);

  return (
    <div
      className="absolute z-20 overflow-hidden rounded-xl border shadow-[0_18px_50px_var(--canvas-shadow-soft)]"
      style={
        {
          left: x,
          top: y,
          width: node.width,
          height: node.height,
          background: theme.node.panel,
          borderColor: theme.node.stroke,
          "--batch-from-x": `${-x}px`,
          "--batch-from-y": `${-y}px`,
          "--batch-from-rotate": `${4 + index * 2}deg`,
          animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
        } as React.CSSProperties
      }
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
            <Star style={{ color: selectionBlue }} />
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

function ImageNodeContent(props: NodeContentRendererProps) {
  if (!props.node.metadata?.content && !props.isBatchRoot)
    return <EmptyImageContent />;

  return (
    <ImageContent
      node={props.node}
      batchExpanded={props.batchExpanded}
      scale={props.scale}
      onToggleBatch={props.onToggleBatch}
      onSetBatchPrimary={props.onSetBatchPrimary}
      onDuplicateBatchImage={props.onDuplicateBatchImage}
      onDownloadBatchImage={props.onDownloadBatchImage}
      onRetryBatchImage={props.onRetryBatchImage}
      onDeleteBatchImage={props.onDeleteBatchImage}
      onViewBatchImage={props.onViewBatchImage}
    />
  );
}

const mediaPlaceholderDescriptions = {
  [CanvasNodeType.Image]: "输入画面描述，或添加参考图片开始创作",
  [CanvasNodeType.Video]: "输入镜头描述，或添加参考素材开始创作",
  [CanvasNodeType.Audio]: "选中节点，添加已上传的音频素材",
};

function EmptyMediaContent({
  type,
}: {
  type: keyof typeof mediaPlaceholderDescriptions;
}) {
  return (
    <Empty className="canvas-node-placeholder" data-node-type={type}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {getNodeDefinition(type)?.icon ?? <ImageIcon />}
        </EmptyMedia>
        <EmptyDescription className="sr-only">
          {mediaPlaceholderDescriptions[type]}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function EmptyImageContent() {
  return <EmptyMediaContent type={CanvasNodeType.Image} />;
}

function VideoNodeContent({ node }: NodeContentRendererProps) {
  if (!node.metadata?.content)
    return <EmptyMediaContent type={CanvasNodeType.Video} />;
  return <CanvasVideoPlayer node={node} />;
}

function AudioNodeContent({ node }: NodeContentRendererProps) {
  const src = node.metadata?.content;
  return src ? (
    <CanvasAudioPlayer key={src} src={src} title={node.title} />
  ) : (
    <EmptyMediaContent type={CanvasNodeType.Audio} />
  );
}

function ImageContent({
  node,
  batchExpanded,
  scale,
  onToggleBatch,
  onSetBatchPrimary,
  onDuplicateBatchImage,
  onDownloadBatchImage,
  onRetryBatchImage,
  onDeleteBatchImage,
  onViewBatchImage,
}: {
  node: CanvasNodeData;
  batchExpanded: boolean;
  scale: number;
  onToggleBatch?: () => void;
  onSetBatchPrimary?: (imageId: string) => void;
  onDuplicateBatchImage?: (imageId: string) => void;
  onDownloadBatchImage?: (imageId: string) => void;
  onRetryBatchImage?: (imageId: string) => void;
  onDeleteBatchImage?: (imageId: string) => void;
  onViewBatchImage?: (imageId: string) => void;
}) {
  useSyncExternalStore(
    subscribeImagePreviews,
    getImagePreviewRevision,
    () => 0,
  );
  const previewOnly = useCanvasPreviewOnly();
  const images = node.metadata?.images || [];
  const batchCount = images.length;
  const isBatchRoot = batchCount > 1;
  const primaryImageId = node.metadata?.primaryImageId || images[0]?.id;
  const primaryImage = images.find((image) => image.id === primaryImageId);
  const primaryContent = primaryImage?.content || node.metadata?.content;
  const primaryPreviewUrl = previewUrlFor(
    primaryImage?.storageKey || node.metadata?.storageKey,
  );
  const primarySource = primaryContent
    ? pickImageSource({
        previewUrl: primaryPreviewUrl,
        originalUrl: primaryContent,
        naturalWidth: primaryImage?.naturalWidth || node.metadata?.naturalWidth,
        naturalHeight:
          primaryImage?.naturalHeight || node.metadata?.naturalHeight,
        renderedWidth: node.width,
        renderedHeight: node.height,
        scale,
      })
    : undefined;

  if (
    isBatchRoot &&
    node.documentData?.fileReferences?.some((ref) => ref.purpose === "CONTENT")
  ) {
    const groups = new Map<string, typeof images>();
    for (const image of images) {
      const groupID = image.id.startsWith("result/")
        ? image.id.split("/")[1]
        : "previous";
      const group = groups.get(groupID);
      if (group) group.push(image);
      else groups.set(groupID, [image]);
    }
    return (
      <div className="relative size-full">
        <PreviewImage
          src={primarySource}
          alt={node.title}
          draggable={false}
          className="size-full rounded-[inherit] object-contain"
        />
        <Popover>
          <PopoverTrigger asChild>
            <Button
              size="sm"
              variant="secondary"
              className="absolute top-2 right-2"
              aria-label={`查看 ${batchCount} 个结果`}
            >
              {batchCount}
              <ChevronRight />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            side="top"
            className="grid max-h-72 w-72 gap-3 overflow-auto"
            aria-label="生成结果"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            onPointerDown={(e) => e.stopPropagation()}
          >
            {Array.from(groups, ([groupID, items]) => (
              <div
                key={groupID}
                role="group"
                aria-label={`同次生成的 ${items.length} 张图片`}
                className="grid grid-cols-2 gap-2 border-t pt-2 first:border-0 first:pt-0"
              >
                {items.map((item) => {
                  const index = images.indexOf(item);
                  return (
                    <div key={item.id} className="relative">
                      <Button
                        variant="ghost"
                        className="h-auto w-full overflow-hidden p-0"
                        aria-label={`${previewOnly ? "预览" : "使用"}结果 ${index + 1}`}
                        aria-pressed={
                          previewOnly ? undefined : primaryImageId === item.id
                        }
                        disabled={!item.content}
                        onClick={() =>
                          previewOnly
                            ? onViewBatchImage?.(item.id)
                            : onSetBatchPrimary?.(item.id)
                        }
                      >
                        <PreviewImage
                          src={item.content}
                          alt={`结果 ${index + 1}`}
                          className="aspect-video w-full object-cover"
                        />
                      </Button>
                      {!previewOnly && (
                        <div className="flex justify-end gap-1">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`添加结果 ${index + 1} 到画布`}
                            onClick={() => onDuplicateBatchImage?.(item.id)}
                          >
                            <Plus />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`下载结果 ${index + 1}`}
                            onClick={() => onDownloadBatchImage?.(item.id)}
                          >
                            <Download />
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </PopoverContent>
        </Popover>
      </div>
    );
  }
  return (
    <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
      {batchExpanded
        ? images
            .filter((image) => image.id !== primaryImageId)
            .map((image, index) => (
              <ExpandedImageCard
                key={image.id}
                node={node}
                image={image}
                index={index}
                scale={scale}
                onView={() => onViewBatchImage?.(image.id)}
                onSetPrimary={() => onSetBatchPrimary?.(image.id)}
                onDuplicate={() => onDuplicateBatchImage?.(image.id)}
                onDownload={() => onDownloadBatchImage?.(image.id)}
                onRetry={() => onRetryBatchImage?.(image.id)}
                onDelete={() => onDeleteBatchImage?.(image.id)}
              />
            ))
        : null}
      <div className="h-full w-full overflow-hidden rounded-[inherit]">
        {primaryContent ? (
          <PreviewImage
            src={primarySource}
            alt={node.title}
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            className="pointer-events-none block h-full w-full object-contain select-none"
          />
        ) : (
          <ImageSlotStatus image={primaryImage} />
        )}
      </div>
      {!previewOnly && primaryImage?.status === "error" ? (
        <BatchImageFailureActions
          placement="left"
          onRetry={() => onRetryBatchImage?.(primaryImage.id)}
          onDelete={() => onDeleteBatchImage?.(primaryImage.id)}
        />
      ) : null}
      {!previewOnly && primaryImage?.content ? (
        <Button
          variant="outline"
          type="button"
          className="pointer-events-none absolute top-2.5 left-2.5 z-30 flex h-8 items-center gap-1 border px-2 opacity-0 backdrop-blur-md transition group-hover/node:pointer-events-auto group-hover/node:opacity-100 hover:scale-[1.02]"
          title={"下载"}
          onClick={(event) => (
            event.stopPropagation(),
            onDownloadBatchImage?.(primaryImage.id)
          )}
        >
          <Download />
          {"下载"}
        </Button>
      ) : null}
      {isBatchRoot ? (
        <Button
          variant="outline"
          type="button"
          className="absolute top-2.5 right-2.5 z-30 flex h-8 items-center justify-center gap-1.5 border px-3 backdrop-blur-md transition hover:scale-[1.02]"
          aria-label={batchExpanded ? "图片组已展开" : "图片组已收起"}
          onClick={(event) => {
            event.stopPropagation();
            onToggleBatch?.();
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="leading-none">{`${batchCount} 张`}</span>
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

function ExpandedImageCard({
  node,
  image,
  index,
  scale,
  onView,
  onSetPrimary,
  onDuplicate,
  onDownload,
  onRetry,
  onDelete,
}: {
  node: CanvasNodeData;
  image: CanvasNodeImage;
  index: number;
  scale: number;
  onView: () => void;
  onSetPrimary: () => void;
  onDuplicate: () => void;
  onDownload: () => void;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  useSyncExternalStore(
    subscribeImagePreviews,
    getImagePreviewRevision,
    () => 0,
  );
  const previewOnly = useCanvasPreviewOnly();
  const count = node.metadata?.images?.length || 0;
  const columns = Math.min(count, 4);
  const rows = Math.ceil(count / columns);
  const rootSlot = (rows - 1) * columns;
  const slot = index >= rootSlot ? index + 1 : index;
  const column = slot % columns;
  const row = Math.floor(slot / columns);
  const x = column * (node.width + 18);
  const y = (row - rows + 1) * (node.height + 18);
  const source = image.content
    ? pickImageSource({
        previewUrl: previewUrlFor(image.storageKey),
        originalUrl: image.content,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        renderedWidth: node.width,
        renderedHeight: node.height,
        scale,
      })
    : undefined;

  return (
    <div
      className={cn(
        "absolute z-20 overflow-hidden rounded-xl",
        image.content
          ? ""
          : "border shadow-[0_18px_50px_var(--canvas-shadow-strong)]",
      )}
      style={
        {
          left: x,
          top: y,
          width: node.width,
          height: node.height,
          background: "transparent",
          borderColor: theme.node.stroke,
          "--batch-from-x": `${-x}px`,
          "--batch-from-y": `${-y}px`,
          "--batch-from-rotate": `${4 + index * 2}deg`,
          animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
        } as React.CSSProperties
      }
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        if (
          !image.content ||
          (event.target instanceof Element && event.target.closest("button"))
        )
          return;
        event.stopPropagation();
        onView();
      }}
    >
      {image.content ? (
        <PreviewImage
          src={source}
          alt={node.title}
          draggable={false}
          className="pointer-events-none h-full w-full object-contain select-none"
        />
      ) : (
        <ImageSlotStatus image={image} />
      )}
      {!previewOnly && image.content ? (
        <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/node:pointer-events-auto group-hover/node:opacity-100">
          <Button
            variant="outline"
            type="button"
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 border px-1.5 backdrop-blur-md transition hover:scale-[1.02]"
            title={"下载"}
            onClick={(event) => (event.stopPropagation(), onDownload())}
          >
            <Download className="shrink-0" />
            <span className="truncate">{"下载"}</span>
          </Button>
          <Button
            variant="outline"
            type="button"
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 border px-1.5 backdrop-blur-md transition hover:scale-[1.02]"
            title={"创建副本"}
            onClick={(event) => (event.stopPropagation(), onDuplicate())}
          >
            <Copy className="shrink-0" />
            <span className="truncate">{"创建副本"}</span>
          </Button>
          <Button
            variant="outline"
            type="button"
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 border px-1.5 backdrop-blur-md transition hover:scale-[1.02]"
            title={"设为主图"}
            onClick={(event) => (event.stopPropagation(), onSetPrimary())}
          >
            <Star className="shrink-0" style={{ color: selectionBlue }} />
            <span className="truncate">{"设为主图"}</span>
          </Button>
        </div>
      ) : null}
      {!previewOnly && image.status === "error" ? (
        <BatchImageFailureActions
          placement="right"
          onRetry={onRetry}
          onDelete={onDelete}
        />
      ) : null}
    </div>
  );
}

function BatchImageFailureActions({
  placement,
  onRetry,
  onDelete,
}: {
  placement: "left" | "right";
  onRetry: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={cn(
        "absolute top-3 z-30 flex items-center gap-1.5",
        placement === "left" ? "left-3" : "right-3",
      )}
    >
      <Button
        variant="outline"
        type="button"
        className="flex h-8 items-center gap-1.5 border px-2.5 transition hover:scale-[1.02]"
        onClick={(event) => (event.stopPropagation(), onRetry())}
      >
        <RefreshCw />
        {"重试"}
      </Button>
      <Button
        variant="destructive"
        size="icon-sm"
        type="button"
        className="grid size-8 place-items-center border transition hover:scale-[1.02]"
        onClick={(event) => (event.stopPropagation(), onDelete())}
        aria-label={"删除"}
        title={"删除"}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

function ImageSlotStatus({ image }: { image?: CanvasNodeImage }) {
  if (image?.status === "error") return <GenerationResultEmpty kind="image" />;
  return <GenerationPlaceholder />;
}

function ImageInfoBar({ node }: { node: CanvasNodeData }) {
  const width = Math.round(node.metadata?.naturalWidth || node.width);
  const height = Math.round(node.metadata?.naturalHeight || node.height);
  const size = formatBytes(node.metadata?.bytes || 0);
  return (
    <div className="pointer-events-none absolute right-3 bottom-3 z-40 max-w-canvas-dialog">
      <span className="bg-media-backdrop/55 text-media-foreground max-w-full truncate rounded-md px-2 py-1 text-xs leading-none font-medium backdrop-blur-sm">
        {width} x {height}
        {size ? ` · ${size}` : ""}
      </span>
    </div>
  );
}

function BatchFrame({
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
                className="absolute rounded-[inherit] border shadow-card transition-all duration-300 group-hover/batch:translate-x-1"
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
const resizeHandles: {
  handle: CanvasResizeHandle;
  label: string;
  cursor: string;
}[] = [
  {
    handle: "top-left",
    label: "左上角",
    cursor: "nwse-resize",
  },
  {
    handle: "top",
    label: "上边",
    cursor: "ns-resize",
  },
  {
    handle: "top-right",
    label: "右上角",
    cursor: "nesw-resize",
  },
  {
    handle: "right",
    label: "右边",
    cursor: "ew-resize",
  },
  {
    handle: "bottom-right",
    label: "右下角",
    cursor: "nwse-resize",
  },
  {
    handle: "bottom",
    label: "下边",
    cursor: "ns-resize",
  },
  {
    handle: "bottom-left",
    label: "左下角",
    cursor: "nesw-resize",
  },
  {
    handle: "left",
    label: "左边",
    cursor: "ew-resize",
  },
];
function ResizeHandles({
  scale,
  onPointerDown,
  onKeyDown,
}: {
  scale: number;
  onPointerDown: (
    event: React.PointerEvent<HTMLButtonElement>,
    handle: CanvasResizeHandle,
  ) => void;
  onKeyDown: (event: React.KeyboardEvent, handle: CanvasResizeHandle) => void;
}) {
  // Hot zones stay in screen pixels while the node body follows canvas zoom.
  const unit = 1 / Math.max(scale, 0.01);
  return resizeHandles.map(({ handle, label, cursor }) => {
    const corner = handle.includes("-");
    const horizontal = handle === "top" || handle === "bottom";
    const position: React.CSSProperties = corner
      ? {
          [handle.includes("left") ? "left" : "right"]: -16 * unit,
          [handle.includes("top") ? "top" : "bottom"]: -16 * unit,
          width: 24 * unit,
          height: 24 * unit,
        }
      : horizontal
        ? {
            left: 12 * unit,
            right: 12 * unit,
            [handle]: -9 * unit,
            width: "auto",
            height: 10 * unit,
          }
        : {
            top: 12 * unit,
            bottom: 12 * unit,
            [handle]: -9 * unit,
            width: 10 * unit,
            height: "auto",
          };
    return (
      <Button
        key={handle}
        variant="ghost"
        size="icon-lg"
        aria-label={`调整节点大小：${label}`}
        title={`拖动或方向键调整${label}${handle.includes("-") ? "" : "；Enter 重置该方向尺寸"}`}
        data-canvas-no-pan
        data-canvas-resize-handle
        className="canvas-node-resize absolute z-50"
        style={{ ...position, cursor }}
        onPointerDown={(event) => {
          event.stopPropagation();
          if (event.button === 0) onPointerDown(event, handle);
        }}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => onKeyDown(event, handle)}
      >
        {handle === "bottom-right" && (
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="canvas-node-resize-mark"
            style={{
              width: 16 * unit,
              height: 16 * unit,
              right: 22 * unit,
              bottom: 22 * unit,
            }}
          >
            <path
              d="M4 12 12 4M8 12 12 8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </svg>
        )}
      </Button>
    );
  });
}
