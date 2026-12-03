"use client";

import { useEffect, useRef, useState } from "react";
import {
  GripHorizontal,
  Minimize2,
  PanelsTopLeft,
  PictureInPicture2,
  MessageSquarePlus,
  Scan,
  X,
} from "lucide-react";
import { CanvasConversationMenu } from "./canvas-conversation-menu";
import { canvasConversationStarters } from "./assistant-skills";
import { useConversationWindow } from "./canvas-conversation-window";
import "./canvas-conversation.css";
import { ConversationResizeHandle } from "@/components/conversations/conversation-resize-handle";
import {
  ConversationWorkspace,
  type ConversationWorkspaceHandle,
} from "@/components/conversations/conversation-workspace";
import Link from "next/link";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FeedbackAlert } from "@/components/feedback/feedback-alert";
import { Button } from "@/components/ui/button";
import { readErrorMessage } from "@/lib/read-error";
import {
  findCanvasConversation,
  type CanvasConversationScope,
} from "./canvas-conversation";

export function CanvasConversationPanel({
  actorID,
  initialSession,
  selection,
  selectedNodeTitle,
  onClearSelection,
  sourceConversationHref,
  scopeID,
  projectID,
  canvasID,
  writable,
  open,
  width,
  onWidthChange,
  onClose,
  onOpenLegacy,
}: CanvasConversationScope & {
  initialSession?: string;
  selection?: import("@/components/conversations/use-conversation").CanvasSelection;
  selectedNodeTitle?: string;
  onClearSelection?: () => void;
  sourceConversationHref?: string;
  writable: boolean;
  open: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
  onOpenLegacy: () => void;
}) {
  const [edit, setEdit] = useState<{
    selection: typeof selection;
    field: "framing" | "dialogue";
  }>();
  const field =
    selection?.node_ids.length === 1 && edit?.selection === selection
      ? edit?.field
      : undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const composer = useRef<ConversationWorkspaceHandle>(null);
  const windowState = useConversationWindow(panel, onWidthChange);
  const [session, setSession] = useState<string | null | undefined>(
    initialSession,
  );
  const [sessionTitle, setSessionTitle] = useState<string>();
  const [locked, setLocked] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (initialSession) return;
    const controller = new AbortController();
    void findCanvasConversation(
      { actorID, scopeID, projectID, canvasID },
      controller.signal,
    )
      .then((id) => {
        if (!controller.signal.aborted) setSession(id);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setSessionError(readErrorMessage(error));
      });
    return () => controller.abort();
  }, [actorID, scopeID, projectID, canvasID, initialSession, attempt]);

  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  const selectionControls = selection && (
    <div
      className="canvas-conversation-selection"
      role="group"
      aria-label="画布选区"
    >
      <span className="canvas-selection-chip">
        <Scan aria-hidden="true" />
        <span className="truncate" title={selectedNodeTitle}>
          {selection.node_ids.length === 1 && selectedNodeTitle
            ? selectedNodeTitle
            : `已选 ${selection.node_ids.length} 个节点`}
        </span>
        {onClearSelection && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="清除选区"
            title="清除选区"
            onClick={() => {
              onClearSelection();
              if (writable && session !== undefined)
                composer.current?.focusPrompt();
              else heading.current?.focus();
            }}
          >
            <X />
          </Button>
        )}
      </span>
      {selection.node_ids.length === 1 && writable && (
        <Select
          value={field ?? "review"}
          onValueChange={(value) => {
            setEdit(
              value === "framing" || value === "dialogue"
                ? { field: value, selection }
                : undefined,
            );
          }}
        >
          <SelectTrigger size="sm" aria-label="选区任务">
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            align="start"
            collisionPadding={12}
            data-canvas-shortcuts-ignore
          >
            <SelectItem value="review">审阅节点</SelectItem>
            <SelectItem value="framing">修改分镜景别</SelectItem>
            <SelectItem value="dialogue">修改分镜对白</SelectItem>
          </SelectContent>
        </Select>
      )}
      {selection.node_ids.length > 32 && (
        <p role="status" className="basis-full text-xs text-muted-foreground">
          每次最多审阅 32 个节点，请缩小选区。
        </p>
      )}
    </div>
  );

  return (
    <section
      ref={panel}
      style={windowState.style}
      data-window-mode={windowState.floating ? "floating" : "docked"}
      data-canvas-shortcuts-ignore
      id="canvas-conversation-panel"
      hidden={!open}
      aria-labelledby="canvas-conversation-heading"
      className="canvas-conversation-panel absolute inset-0 z-[60] bg-card text-card-foreground"
      data-canvas-no-zoom
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.stopPropagation();
        onClose();
      }}
    >
      <ConversationResizeHandle
        controls="canvas-conversation-panel"
        width={Math.min(width, windowState.maxWidth)}
        min={320}
        max={windowState.maxWidth}
        step={20}
        onWidthChange={onWidthChange}
      />
      <div className="flex h-full min-h-0 flex-col">
        <header className="canvas-conversation-heading">
          <h2
            id="canvas-conversation-heading"
            ref={heading}
            tabIndex={-1}
            className="sr-only"
          >
            AI 对话
          </h2>
          <CanvasConversationMenu
            actorID={actorID}
            canvasID={canvasID}
            projectID={projectID}
            scopeID={scopeID}
            title={sessionTitle || "新会话"}
            sessionID={session}
            locked={locked || (session === undefined && !sessionError)}
            onChoose={setSession}
            onOpenLegacy={onOpenLegacy}
          />
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="新建会话"
              disabled={!session || locked || !writable}
              title={!session ? "仅支持新建一个空会话" : "新建会话"}
              onClick={() => {
                setSession(null);
                setSessionTitle(undefined);
              }}
            >
              <MessageSquarePlus />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="max-md:hidden"
              aria-label={windowState.floating ? "固定到侧边栏" : "切换到浮窗"}
              title={windowState.floating ? "固定到侧边栏" : "切换到浮窗"}
              onClick={() => windowState.setFloating(!windowState.floating)}
            >
              {windowState.floating ? <PanelsTopLeft /> : <PictureInPicture2 />}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="收起 AI 对话"
              title="收起"
              onClick={onClose}
            >
              <Minimize2 />
            </Button>
          </div>
        </header>
        {windowState.floating && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="canvas-window-move"
              aria-label="移动对话浮窗"
              title="拖动或使用方向键移动"
              {...windowState.handle("move")}
            >
              <GripHorizontal aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="canvas-window-height"
              data-edge="top"
              aria-label="调整浮窗高度"
              title="拖动或使用上下键调整高度"
              {...windowState.handle("top")}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="canvas-window-height"
              data-edge="bottom"
              aria-label="从底部调整浮窗高度"
              {...windowState.handle("bottom")}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="canvas-window-right"
              aria-label="从右侧调整浮窗宽度"
              {...windowState.handle("right")}
            />
          </>
        )}
        <div className="canvas-conversation-body">
          {(!writable || session === undefined) && selectionControls}
          {sourceConversationHref && (
            <Button asChild variant="outline" className="mb-2">
              <Link href={sourceConversationHref}>查看发起空间的原对话</Link>
            </Button>
          )}
          {session === undefined ? (
            sessionError ? (
              <FeedbackAlert
                tone="error"
                title={sessionError}
                actions={
                  <Button
                    variant="outline"
                    size="sm"
                    data-size="feedback"
                    onClick={() => {
                      setSessionError("");
                      setAttempt((value) => value + 1);
                    }}
                  >
                    重新读取
                  </Button>
                }
              />
            ) : (
              <p role="status" className="px-2 text-sm text-muted-foreground">
                正在查找画布对话…
              </p>
            )
          ) : (
            <ConversationWorkspace
              ref={composer}
              onLock={setLocked}
              headerActions={selectionControls}
              onSessionTitleChange={setSessionTitle}
              onAccepted={(id) => setSession(id)}
              ownerKey={`${actorID}/${scopeID}`}
              projectID={projectID}
              canvasID={canvasID}
              sessionID={session ?? undefined}
              enabled={!selection || selection.node_ids.length <= 32}
              requiredPackage={
                field
                  ? "canvas-shot-field"
                  : selection
                    ? "canvas-selection-review"
                    : undefined
              }
              canvasSelection={selection}
              shotField={field}
              writable={writable}
              panel="canvas"
              compactEntry
              panelEmptyMessage={null}
              panelWelcome={
                <div className="canvas-conversation-welcome">
                  <h3>探索更多专业创作模式</h3>
                  <div role="group" aria-label="专业创作模式">
                    {canvasConversationStarters.map((item) => (
                      <Button
                        key={item.id}
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={locked}
                        onClick={() => {
                          if (composer.current?.appendText(item.description))
                            composer.current.focusPrompt();
                        }}
                      >
                        <span aria-hidden="true">/</span>
                        {item.title}
                      </Button>
                    ))}
                  </div>
                </div>
              }
              onChooseProject={() => {}}
            />
          )}
          {session !== undefined && writable && (
            <small className="canvas-conversation-attribution">
              以上内容由 AI 生成
            </small>
          )}
        </div>
      </div>
    </section>
  );
}
