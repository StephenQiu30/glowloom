"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { hasCanvasOverlay, isImeComposing } from "@glowloom/canvas";
import {
  GripHorizontal,
  Minimize2,
  PanelsTopLeft,
  PictureInPicture2,
  MessageSquarePlus,
} from "lucide-react";
import type { createCanvasAssistantAdoption } from "./canvas-assistant-adoption";
import { useMediaDestination } from "./use-media-destination";
import { CanvasConversationMenu } from "./canvas-conversation-menu";
import { useConversationWindow } from "./canvas-conversation-window";
import { useIsMobile } from "@/hooks/use-mobile";
import { ConversationResizeHandle } from "@/components/conversations/conversation-resize-handle";
import {
  ConversationWorkspace,
  type ConversationWorkspaceHandle,
} from "@/components/conversations/conversation-workspace";
import Link from "next/link";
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
  contextIDs,
  adoption,
  canvasMentions,
  sourceConversationHref,
  scopeID,
  projectID,
  canvasID,
  writable,
  open,
  width,
  onWidthChange,
  onClose,
  onCanvasSceneApplied,
}: CanvasConversationScope & {
  initialSession?: string;
  contextIDs: readonly string[];
  adoption?: ReturnType<typeof createCanvasAssistantAdoption>;
  canvasMentions?: import("@/components/generation/reference-source").CanvasMentionContext;
  sourceConversationHref?: string;
  writable: boolean;
  open: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
  onCanvasSceneApplied?: (
    scene: import("@/components/conversations/conversation-state").ConversationCanvasSceneSync,
  ) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const workspace = useRef<ConversationWorkspaceHandle>(null);
  const panel = useRef<HTMLElement>(null);
  const windowState = useConversationWindow(panel, onWidthChange);
  const mobile = useIsMobile();
  const [session, setSession] = useState<string | null | undefined>(
    initialSession,
  );
  const destination = useMediaDestination(
    open && writable ? adoption : undefined,
    contextIDs,
    session,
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

  // Escape belongs to the focused assistant before Radix's document listener
  // can dismiss the node generator. Its own menus still close first.
  const collapse = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    heading.current?.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.repeat ||
        isImeComposing(event) ||
        !(event.target instanceof Node) ||
        !panel.current?.contains(event.target) ||
        hasCanvasOverlay(document)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      collapse();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [open]);

  // Do not take focus back if the creator switched to another control while
  // the session or editor was loading.
  useEffect(() => {
    if (
      open &&
      writable &&
      session !== undefined &&
      document.activeElement === heading.current
    ) {
      workspace.current?.focusPrompt();
    }
  }, [open, writable, session]);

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
          <Typeset
            as="h2"
            id="canvas-conversation-heading"
            ref={heading}
            tabIndex={-1}
            className="sr-only"
          >
            AI 对话
          </Typeset>
          <CanvasConversationMenu
            actorID={actorID}
            canvasID={canvasID}
            projectID={projectID}
            scopeID={scopeID}
            title={sessionTitle || (session ? "当前会话" : "新会话")}
            sessionID={session}
            locked={locked || (session === undefined && !sessionError)}
            onChoose={setSession}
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
              <Typeset variant="muted" role="status" className="px-2">
                正在查找画布对话…
              </Typeset>
            )
          ) : (
            <ConversationWorkspace
              ref={workspace}
              onLock={setLocked}
              canvasContextIDs={contextIDs}
              onAdoptResult={destination.adopt}
              onAdoptText={adoption?.adoptText}
              onSessionTitleChange={setSessionTitle}
              onAccepted={(id) => setSession(id)}
              onCanvasSceneApplied={onCanvasSceneApplied}
              onOpenCanvasScene={
                onCanvasSceneApplied &&
                ((scene) => {
                  onCanvasSceneApplied(scene);
                  // Only an explicit jump may dismiss a full-width conversation.
                  if (mobile && scene.focusRequest) onClose();
                })
              }
              ownerKey={`${actorID}/${scopeID}`}
              projectID={projectID}
              canvasID={canvasID}
              sessionID={session ?? undefined}
              canvasMentions={canvasMentions}
              enabled
              writable={writable}
              panel="canvas"
              compactEntry
              panelEmptyMessage={null}
              onChooseProject={() => {}}
            />
          )}
          {session !== undefined && writable && (
            <Typeset
              as="small"
              variant="caption"
              className="block flex-none p-(--assistant-gutter) text-center"
            >
              以上内容由 AI 生成
            </Typeset>
          )}
        </div>
      </div>
      {destination.dialog}
    </section>
  );
}
