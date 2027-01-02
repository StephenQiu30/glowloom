"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { cn } from "cn";
import {
  CONVERSATION_DEFAULT_WIDTH,
  CONVERSATION_MIN_WIDTH,
  conversationPanelLimit,
} from "@/components/canvas-editor/lib/canvas-work-area";
import { ArrowLeft, Minimize2, Sparkles } from "lucide-react";
import { DramaAccountToolbar } from "./drama-account-toolbar";
import { ConversationResizeHandle } from "@/components/conversations/conversation-resize-handle";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Card, CardHeader } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { IconAction } from "@/components/ui/icon-action";
import styles from "./project-workspace.module.css";

export function DramaWorkspaceLayout({
  settings,
  navigation,
  projectToolbar,
  assistantToolbar,
  assistantID,
  assistantTrigger,
  assetView,
  stageActions,
  assistant,
  children,
  stageRef,
  inspectorRef,
  open,
  onOpenChange,
  mobile,
  scopeID,
  locked,
}: {
  settings?: ReactNode;
  navigation: ReactNode;
  projectToolbar: ReactNode;
  assistantToolbar: ReactNode;
  assistantID: string;
  assistantTrigger: RefObject<HTMLButtonElement | null>;
  assetView?: "list" | "canvas";
  stageActions?: ReactNode;
  assistant: ReactNode;
  children: ReactNode;
  stageRef: Ref<HTMLDivElement>;
  inspectorRef?: Ref<HTMLDivElement>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mobile: boolean;
  scopeID: string;
  locked: boolean;
}) {
  const canvasAssistant = assetView === "canvas";
  const assistantClose = useRef<HTMLButtonElement>(null);
  const showAssistantLauncher = !open && !canvasAssistant;
  const [assistantWidth, setAssistantWidth] = useState<number>();
  const [editorElement, setEditorElement] = useState<HTMLDivElement | null>(
    null,
  );
  const [editorWidth, setEditorWidth] = useState<number>();
  useEffect(() => {
    if (!editorElement) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setEditorWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(editorElement);
    return () => observer.disconnect();
  }, [editorElement]);
  const toolbarRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const toolbar = toolbarRef.current;
    const stage = toolbar?.parentElement;
    if (!canvasAssistant || !toolbar || !stage) return;
    const observer = new ResizeObserver(() => {
      stage.style.setProperty(
        "--drama-canvas-header-height",
        `${toolbar.offsetHeight}px`,
      );
    });
    observer.observe(toolbar, { box: "border-box" });
    return () => {
      observer.disconnect();
      stage.style.removeProperty("--drama-canvas-header-height");
    };
  }, [canvasAssistant]);
  const assistantMaxWidth =
    editorWidth === undefined
      ? CONVERSATION_DEFAULT_WIDTH
      : conversationPanelLimit(editorWidth, false);
  // Use the same available width across script, list and canvas. The
  // initial CSS size also applies before ResizeObserver delivers its first read.
  const preferred = Math.max(
    CONVERSATION_DEFAULT_WIDTH,
    Math.min(600, Math.round((editorWidth ?? 0) * 0.32)),
  );
  const dockWidth = Math.min(assistantWidth ?? preferred, assistantMaxWidth);
  return (
    <Collapsible
      className={styles.workspace}
      data-canvas-chrome={canvasAssistant || undefined}
      open={open}
      onOpenChange={onOpenChange}
    >
      {navigation}
      <div className={styles.editor} ref={setEditorElement}>
        <section
          className={cn(styles.stageColumn, "@container/stage")}
          aria-label="项目工作区"
          data-assistant-only={(mobile && open) || undefined}
        >
          <header
            ref={toolbarRef}
            className={cn(
              "flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1.5 @2xl/stage:min-h-16 @2xl/stage:px-4",
              assetView && "gap-x-1 @7xl/stage:gap-x-2",
            )}
          >
            {projectToolbar}
            <DramaAccountToolbar
              settings={settings}
              scopeID={scopeID}
              locked={locked}
              compact={
                mobile ||
                (editorWidth !== undefined &&
                  editorWidth - (open ? dockWidth : 0) <
                    CONVERSATION_DEFAULT_WIDTH * 2.5)
              }
            />
          </header>
          <div className={styles.stageViewport}>
            <div ref={stageRef} className={styles.content}>
              {children}
            </div>
            <div ref={inspectorRef} className={styles.inspector} />
          </div>
          {(stageActions || showAssistantLauncher) && (
            <footer className={styles.stageFooter}>
              {stageActions}
              {showAssistantLauncher && (
                <CollapsibleTrigger asChild>
                  <Button
                    ref={assistantTrigger}
                    variant="secondary"
                    size="lg"
                    aria-label="展开短剧助手"
                    aria-controls={assistantID}
                    className={styles.assistantLauncher}
                    onClick={() =>
                      requestAnimationFrame(() =>
                        assistantClose.current?.focus(),
                      )
                    }
                  >
                    <Sparkles data-icon="inline-start" />与 AI 对话
                  </Button>
                </CollapsibleTrigger>
              )}
            </footer>
          )}
        </section>
        <CollapsibleContent asChild forceMount>
          <aside
            role="complementary"
            hidden={!open}
            aria-label="短剧助手"
            className={styles.assistantDock}
            style={
              {
                "--assistant-width":
                  editorWidth === undefined && !assistantWidth
                    ? `clamp(${CONVERSATION_DEFAULT_WIDTH}px, 32%, 600px)`
                    : `${dockWidth}px`,
              } as CSSProperties
            }
          >
            {!mobile && (
              <ConversationResizeHandle
                controls={assistantID}
                width={dockWidth}
                min={CONVERSATION_MIN_WIDTH}
                max={assistantMaxWidth}
                step={8}
                onWidthChange={setAssistantWidth}
                className="left-0 data-vertical:w-2"
              />
            )}
            <Dialog>
              <Card id={assistantID} size="sm" className={styles.assistant}>
                <CardHeader className="flex h-14 min-w-0 shrink-0 items-center gap-1 px-3">
                  {assistantToolbar}
                  <CollapsibleTrigger asChild>
                    <IconAction
                      ref={assistantClose}
                      label="关闭助手"
                      icon={mobile ? ArrowLeft : Minimize2}
                      text={mobile ? "返回" : undefined}
                      className="pointer-coarse:min-h-11"
                      onClick={() =>
                        requestAnimationFrame(() =>
                          assistantTrigger.current?.focus(),
                        )
                      }
                    />
                  </CollapsibleTrigger>
                </CardHeader>
                <div className={styles.assistantContent}>{assistant}</div>
                <Typeset className={styles.disclosure}>
                  以上内容由 AI 生成
                </Typeset>
              </Card>
            </Dialog>
          </aside>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
