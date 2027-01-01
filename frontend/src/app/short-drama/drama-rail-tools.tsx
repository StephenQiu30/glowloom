"use client";

import { useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { Brain, CircleHelp, Clock3, Lightbulb } from "lucide-react";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarFooter,
  SidebarSeparator,
} from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Typeset } from "@/components/ui/typeset";
import { DramaShortcuts } from "./drama-account-toolbar";

const ProjectMemoryDialog = dynamic(() =>
  import("@/components/conversations/project-memory-dialog").then(
    (m) => m.ProjectMemoryDialog,
  ),
);
const InspirationGallery = dynamic(() =>
  import("@/components/inspiration/gallery").then((m) => m.InspirationGallery),
);
const CanvasGenerationHistory = dynamic(() =>
  import("@/components/canvas-editor/history/canvas-history-dialog").then(
    (m) => m.CanvasGenerationHistory,
  ),
);

function Tool({
  label,
  children,
  disabled,
  onClick,
}: {
  label: string;
  children: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const button = (
    <SidebarMenuButton
      className="size-10 justify-center rounded-lg"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </SidebarMenuButton>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {onClick ? button : <PopoverTrigger asChild>{button}</PopoverTrigger>}
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function DramaRailTools({
  projectID,
  canvasID,
  locked,
  writable,
  onLocate,
}: {
  projectID: string;
  canvasID?: string;
  locked: boolean;
  writable: boolean;
  onLocate: (id: string) => void;
}) {
  const [history, setHistory] = useState(false);
  const [memory, setMemory] = useState(false);
  return (
    <>
      <SidebarSeparator className="mx-auto my-2 data-horizontal:w-6" />
      <SidebarMenu className="items-center gap-3">
        <SidebarMenuItem>
          <Popover open={history} onOpenChange={setHistory}>
            <Tool label="生成历史" disabled={locked || !canvasID}>
              <Clock3 />
            </Tool>
            <PopoverContent
              side="right"
              collisionPadding={12}
              aria-label="生成历史"
              className="canvas-header-popup w-80 max-w-[calc(100vw-4rem)] gap-0 p-0"
            >
              {canvasID && (
                <CanvasGenerationHistory
                  key={canvasID}
                  projectID={projectID}
                  canvasID={canvasID}
                  onLocate={(id) => {
                    setHistory(false);
                    onLocate(id);
                  }}
                />
              )}
            </PopoverContent>
          </Popover>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <Tool
            label="项目记忆"
            disabled={!writable || locked}
            onClick={() => setMemory(true)}
          >
            <Brain />
          </Tool>
          {memory && writable && (
            <ProjectMemoryDialog
              projectID={projectID}
              initialStatement=""
              onClose={() => setMemory(false)}
            />
          )}
        </SidebarMenuItem>
        <SidebarMenuItem>
          <Popover>
            <Tool label="灵感库">
              <Lightbulb />
            </Tool>
            <PopoverContent
              side="right"
              aria-label="灵感库"
              collisionPadding={12}
              className="w-90 max-w-[calc(100vw-4rem)] rounded-xl p-4"
            >
              <Typeset as="h2" variant="section">
                灵感库
              </Typeset>
              <ScrollArea className="max-h-[72dvh] [&_[data-slot=scroll-area-viewport]]:max-h-[72dvh] [&_[data-slot=scroll-area-viewport]>div]:block!">
                <div className="@container/home-page">
                  <InspirationGallery />
                </div>
              </ScrollArea>
            </PopoverContent>
          </Popover>
        </SidebarMenuItem>
      </SidebarMenu>
    </>
  );
}

export function DramaRailHelp() {
  return (
    <SidebarFooter className="items-center px-0">
      <Popover>
        <Tool label="帮助中心">
          <CircleHelp />
        </Tool>
        <PopoverContent
          side="right"
          align="end"
          aria-label="帮助中心"
          className="p-4"
        >
          <Typeset as="h2" variant="label">
            快捷键
          </Typeset>
          <DramaShortcuts />
        </PopoverContent>
      </Popover>
    </SidebarFooter>
  );
}
