"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { Minimize2, Sparkles } from "lucide-react";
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

const minAssistantWidth = 400;
const maxAssistantWidth = 600;
const minStageWidth = 300;

export function DramaWorkspaceLayout({
  settings,
  navigation,
  projectToolbar,
  assistantToolbar,
  assistantID,
  assistantTrigger,
  canvasAssistant,
  stageActions,
  assistant,
  children,
  stageRef,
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
  canvasAssistant: boolean;
  stageActions?: ReactNode;
  assistant: ReactNode;
  children: ReactNode;
  stageRef: Ref<HTMLDivElement>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mobile: boolean;
  scopeID: string;
  locked: boolean;
}) {
  const assistantClose = useRef<HTMLButtonElement>(null);
  const showAssistantLauncher = !open && !canvasAssistant;
  const [assistantWidth, setAssistantWidth] = useState(412);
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
  const assistantMaxWidth =
    editorWidth === undefined
      ? maxAssistantWidth
      : Math.max(
          minAssistantWidth,
          Math.min(maxAssistantWidth, editorWidth - minStageWidth),
        );
  const dockWidth = Math.min(assistantWidth, assistantMaxWidth);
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
          className={styles.stageColumn}
          aria-label="项目工作区"
          hidden={mobile && open}
        >
          <header className={styles.projectHeader}>
            {projectToolbar}
            <DramaAccountToolbar
              settings={settings}
              scopeID={scopeID}
              locked={locked}
              compact={
                mobile ||
                (editorWidth !== undefined &&
                  editorWidth - (open ? dockWidth : 0) < 760)
              }
            />
          </header>
          <div ref={stageRef} className={styles.content}>
            {children}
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
            style={{ "--assistant-width": `${dockWidth}px` } as CSSProperties}
          >
            <ConversationResizeHandle
              controls={assistantID}
              width={dockWidth}
              min={minAssistantWidth}
              max={assistantMaxWidth}
              step={8}
              onWidthChange={setAssistantWidth}
              className="-left-2 data-vertical:w-4"
            />
            <Dialog>
              <Card id={assistantID} size="sm" className={styles.assistant}>
                <CardHeader className="flex h-14 min-w-0 shrink-0 items-center gap-1 px-3">
                  {assistantToolbar}
                  <CollapsibleTrigger asChild>
                    <IconAction
                      ref={assistantClose}
                      label="关闭助手"
                      icon={Minimize2}
                      onClick={() =>
                        requestAnimationFrame(() =>
                          assistantTrigger.current?.focus(),
                        )
                      }
                    />
                  </CollapsibleTrigger>
                </CardHeader>
                <div className={styles.assistantContent}>{assistant}</div>
                <p className={styles.disclosure}>以上内容由 AI 生成</p>
              </Card>
            </Dialog>
          </aside>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
