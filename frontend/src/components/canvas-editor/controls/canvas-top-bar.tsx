import { useEffect, useId, useRef, useState } from "react";
import "./canvas-top-bar.css";
import { createPortal } from "react-dom";
import {
  CanvasToolbarButton,
  CanvasToolbarDivider,
  CanvasToolbarGroup,
} from "./canvas-toolbar-primitives.tsx";
import { Toolbar } from "@/components/ui/toolbar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";

import {
  Tooltip,
  TooltipProvider,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ChevronDown,
  Pencil,
  FolderOpen,
  Settings2,
  LockKeyhole,
  FolderClosed,
  History,
  Search,
  UserRound,
  Forward,
  Copy,
  Download,
  Plus,
  Trash2,
} from "lucide-react";
import { CanvasNodeSearch } from "../search/canvas-node-search.tsx";
import { CanvasHistoryDialog } from "../history/canvas-history-dialog.tsx";
import { toast } from "@/components/feedback/notification";
import Link from "next/link";
import { BrandMark } from "@/components/brand/brand";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  Popover,
  PopoverContent,
  PopoverAnchor,
  PopoverTrigger,
  PopoverTitle,
} from "@/components/ui/popover";
import {
  CanvasNodeSummary,
  InformationDialog,
} from "./canvas-node-summary.tsx";
import type { CanvasNodeData } from "../types/canvas.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isProjectID } from "@/components/projects/project";
import type { CanvasMoreControl } from "./canvas-toolbar.tsx";
import {
  CANVAS_ASSET_PANEL_ID,
  useCanvasSidePanelStore,
} from "../store/use-canvas-side-panel-store.ts";

export function CanvasTopBar({
  title,
  nodes,
  canvasID,
  projectID,
  onRenameProject,
  onCopyProject,
  onExportProject,
  exportingProject,
  onHome,
  onProjects,
  onCreateProject,
  onDeleteProject,
  saveControl,
  participantsControl,
  presenceConnected,
  renderAccount,
  renderMore,
  compact,
  assetNavigationSlot,
  onFocusNode,
  onCreatePersonalProject,
  onProjectCanvases,
  canSwitchCanvas = true,
  canDeleteCanvas = true,
  canRenameCanvas = true,
  projectCanvas = false,
  projectPath,
}: {
  title: string;
  nodes?: CanvasNodeData[];
  canvasID?: string;
  projectID?: string;
  onFocusNode?: (nodeID: string) => void;
  onRenameProject: () => void;
  onCopyProject?: (trigger: HTMLButtonElement | null) => void;
  canUndo: boolean;
  canRedo: boolean;
  onHome: () => void;
  onProjects: () => void;
  onCreateProject: () => void;
  onDeleteProject: () => void;
  onExportProject: () => void;
  exportingProject?: boolean;
  onImportImage: () => void;
  onOpenPlugins?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  saveControl?: React.ReactNode;
  participantsControl?: React.ReactNode;
  presenceConnected?: boolean;
  renderAccount?: (compact: boolean) => React.ReactNode;
  renderMore?: CanvasMoreControl;
  compact?: boolean;
  assetNavigationSlot?: HTMLElement | null;
  onCreatePersonalProject?: () => void;
  onProjectCanvases?: () => void;
  canSwitchCanvas?: boolean;
  canDeleteCanvas?: boolean;
  canRenameCanvas?: boolean;
  projectCanvas?: boolean;
  projectPath?: string;
}) {
  const isMobile = useIsMobile();
  const compactLayout = compact ?? isMobile;
  const assetPanelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
  const toggleAssetPanel = useCanvasSidePanelStore(
    (state) => state.togglePanel,
  );
  const navigationDocked = assetPanelOpen && !!assetNavigationSlot;
  const focusAfterOpen = useRef(false);
  useEffect(() => {
    if (!navigationDocked || !focusAfterOpen.current) return;
    focusAfterOpen.current = false;
    assetNavigationSlot?.parentElement
      ?.querySelector<HTMLButtonElement>("[data-canvas-side-panel-close]")
      ?.focus();
  }, [assetNavigationSlot, navigationDocked]);
  const headerRef = useRef<HTMLDivElement>(null);
  const projectMenuID = useId();
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  const [information, setInformation] = useState<"basic" | "usage" | null>(
    null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const projectActions =
    !!nodes && isProjectID(projectID) && isProjectID(canvasID);
  const nodeSummary = nodes && (
    <CanvasNodeSummary
      nodes={nodes}
      canvasID={canvasID}
      projectID={projectID}
    />
  );
  const history = (
    <CanvasHistoryDialog
      onUsage={projectActions ? () => setInformation("usage") : undefined}
      onLocate={
        onFocusNode &&
        ((id) => {
          if (nodes?.some((n) => n.id === id)) onFocusNode(id);
          else toast.info("原节点已删除");
        })
      }
    >
      <CanvasToolbarButton
        ref={historyTriggerRef}
        aria-label="生成历史"
        title="生成历史"
      >
        <History />
      </CanvasToolbarButton>
    </CanvasHistoryDialog>
  );
  const search = (
    <CanvasNodeSearch nodes={nodes ?? []} onLocate={(id) => onFocusNode?.(id)}>
      <CanvasToolbarButton
        aria-label="搜索画布"
        title="搜索画布"
        disabled={!onFocusNode}
      >
        <Search />
      </CanvasToolbarButton>
    </CanvasNodeSearch>
  );
  const sharePath =
    isProjectID(projectID) && isProjectID(canvasID)
      ? "/canvas?" +
        new URLSearchParams({ project_id: projectID, canvas_id: canvasID })
      : "";
  const account = renderAccount ? (
    renderAccount(compactLayout)
  ) : (
    <CanvasToolbarButton
      aria-label="账号设置"
      title="账号设置"
      disabled={!canSwitchCanvas}
      asChild={canSwitchCanvas}
    >
      {canSwitchCanvas ? (
        <Link href="/account">
          <UserRound />
        </Link>
      ) : (
        <UserRound />
      )}
    </CanvasToolbarButton>
  );
  const navigation = (
    <CanvasToolbarGroup
      className="canvas-navigation-group"
      appearance="plain"
      aria-label="画布导航"
    >
      <CanvasToolbarButton
        className="canvas-brand"
        aria-label="返回首页"
        title="返回首页"
        disabled={!canSwitchCanvas}
        onClick={onHome}
      >
        <BrandMark monochrome={false} />
      </CanvasToolbarButton>
      <CanvasToolbarButton
        iconOnly={false}
        className="canvas-project-trigger"
        aria-label={`重命名画布：${title}`}
        title={title}
        disabled={!canRenameCanvas}
        onClick={onRenameProject}
      >
        <span className="truncate">{title}</span>
      </CanvasToolbarButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <CanvasToolbarButton
            id={projectMenuID}
            className="canvas-project-menu"
            aria-label="打开画布菜单"
          >
            <ChevronDown />
          </CanvasToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={8}
          className="w-canvas-menu"
          data-canvas-no-zoom
        >
          {projectPath && (
            <DropdownMenuLabel className="text-xs font-normal break-words whitespace-normal">
              所属项目：{projectPath}
            </DropdownMenuLabel>
          )}
          <DropdownMenuGroup>
            {onProjectCanvases && (
              <DropdownMenuItem
                className="h-9"
                disabled={!canSwitchCanvas}
                onSelect={onProjectCanvases}
              >
                <FolderOpen />
                返回所属项目
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              className="h-9"
              disabled={!canRenameCanvas}
              onSelect={onRenameProject}
            >
              <Pencil />
              重命名画布
            </DropdownMenuItem>
            <DropdownMenuItem
              className="h-9"
              disabled={exportingProject}
              onSelect={onExportProject}
            >
              <Download />
              导出画布
            </DropdownMenuItem>
            {renderMore && projectActions && (
              <DropdownMenuItem
                className="h-9"
                onSelect={() => setSettingsOpen(true)}
              >
                <Settings2 />
                画布设置
              </DropdownMenuItem>
            )}
            {onCreatePersonalProject && (
              <DropdownMenuItem
                className="h-9"
                onSelect={onCreatePersonalProject}
              >
                <FolderOpen />
                建立个人项目
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              className="h-9"
              disabled={!canSwitchCanvas}
              onSelect={onProjects}
            >
              <FolderClosed />
              全部项目
            </DropdownMenuItem>
            {!projectCanvas && (
              <DropdownMenuItem
                className="h-9"
                disabled={!canSwitchCanvas}
                onSelect={onCreateProject}
              >
                <Plus />
                新建画布
              </DropdownMenuItem>
            )}
            {canDeleteCanvas && (
              <DropdownMenuItem
                className="h-9"
                variant="destructive"
                onSelect={onDeleteProject}
              >
                <Trash2 />
                删除当前画布
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {!navigationDocked && (
        <>
          <CanvasToolbarDivider />
          <Tooltip>
            <TooltipTrigger asChild>
              <CanvasToolbarButton
                aria-label="资产管理"
                iconOnly={false}
                aria-expanded={assetPanelOpen}
                aria-controls={
                  assetPanelOpen ? CANVAS_ASSET_PANEL_ID : undefined
                }
                data-canvas-side-panel-trigger
                onClick={(event) => {
                  focusAfterOpen.current =
                    !assetPanelOpen && event.detail === 0 && !isMobile;
                  toggleAssetPanel();
                }}
              >
                <FolderClosed aria-hidden="true" />
                <span className="canvas-assets-label">资产管理</span>
              </CanvasToolbarButton>
            </TooltipTrigger>
            <TooltipContent>资产管理</TooltipContent>
          </Tooltip>
        </>
      )}
    </CanvasToolbarGroup>
  );
  return (
    <TooltipProvider>
      <Toolbar
        ref={headerRef}
        data-canvas-no-zoom
        className="canvas-topbar flex-1 justify-between"
      >
        <div className="canvas-chrome-panel pointer-events-auto flex min-w-0 items-center">
          {navigationDocked
            ? createPortal(navigation, assetNavigationSlot)
            : navigation}
          <div className="canvas-status-panel flex items-center gap-1">
            {!compactLayout && nodeSummary}
            {saveControl === undefined ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    role="status"
                    tabIndex={0}
                    className="canvas-save-status shrink-0 px-1.5 text-xs text-muted-foreground"
                  >
                    节点未保存
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  节点编辑仅在当前页面预览，离开会丢失。
                </TooltipContent>
              </Tooltip>
            ) : (
              saveControl
            )}
          </div>
        </div>
        <Popover>
          <PopoverAnchor asChild>
            <div className="canvas-header-actions pointer-events-auto flex shrink-0 items-center">
              <CanvasToolbarGroup
                aria-label={compactLayout ? "搜索" : "搜索与生成历史"}
              >
                {search}
                {!compactLayout && history}
              </CanvasToolbarGroup>
              <CanvasToolbarGroup aria-label="协作与分享">
                {!compactLayout && participantsControl}
                <PopoverTrigger asChild>
                  <CanvasToolbarButton
                    iconOnly={compactLayout}
                    aria-label="分享"
                    className="canvas-share-trigger"
                    title="分享"
                    disabled={!sharePath}
                  >
                    <Forward />
                    {!compactLayout && <span>分享</span>}
                  </CanvasToolbarButton>
                </PopoverTrigger>
              </CanvasToolbarGroup>
              {renderMore?.({
                projectActions: projectActions
                  ? {
                      onInformation: () => setInformation("basic"),
                      onCopy: onCopyProject,
                      settingsOpen,
                      setSettingsOpen,
                      settingsTriggerID: projectMenuID,
                    }
                  : undefined,
                shortcuts: compactLayout ? (
                  <>
                    {" "}
                    {history}
                    {nodeSummary}
                  </>
                ) : undefined,
                appearanceInAccount: !!renderAccount,
              })}
              <CanvasToolbarGroup aria-label="账号与服务">
                {account}
              </CanvasToolbarGroup>
            </div>
          </PopoverAnchor>
          <PopoverContent
            side="bottom"
            align="end"
            sideOffset={8}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              if (event.target instanceof HTMLElement)
                event.target.focus({ preventScroll: true });
            }}
            collisionPadding={12}
            aria-label="分享画布"
            className="canvas-header-popup w-[400px] gap-0 p-0"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            data-canvas-wheel-scroll
          >
            <PopoverTitle className="flex h-[52px] items-center px-4 pt-2">
              分享画布
            </PopoverTitle>
            <CanvasShareLink path={sharePath} />
            <div className="mx-4 my-4 flex items-center gap-3">
              <LockKeyhole className="size-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="text-sm font-medium">按项目权限访问</p>
                <p className="text-xs text-muted-foreground">
                  拥有项目访问权限的成员可打开链接。
                </p>
              </div>
            </div>
            {presenceConnected === false && (
              <p
                role="status"
                className="mx-4 mb-4 text-xs text-muted-foreground"
              >
                在线状态暂不可用
              </p>
            )}
            {compactLayout && participantsControl}
          </PopoverContent>
        </Popover>
      </Toolbar>
      {information && nodes && canvasID && projectID && (
        <InformationDialog
          nodes={nodes}
          canvasID={canvasID}
          projectID={projectID}
          initialTab={information}
          onCloseAutoFocus={(event) => {
            const target =
              (information === "usage" ? historyTriggerRef.current : null) ??
              headerRef.current?.querySelector<HTMLButtonElement>(
                "[data-canvas-more-trigger]",
              );
            if (target) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
          }}
          onClose={() => setInformation(null)}
        />
      )}
    </TooltipProvider>
  );
}

function CanvasShareLink({ path }: { path: string }) {
  const url = new URL(path, window.location.origin).href;
  return (
    <div className="mx-4 mt-3 flex h-10 min-w-0 items-center gap-2 rounded-lg border bg-background/40 ps-3 pe-0.5">
      <Input
        aria-label="画布分享链接"
        readOnly
        value={url}
        className="min-w-0 flex-1 truncate border-0 bg-transparent px-0 text-[13px] shadow-none focus-visible:ring-0 dark:bg-transparent"
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button
        variant="secondary"
        className="h-9 w-[100px] shrink-0 rounded-md px-2"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            toast.success("画布链接已复制");
          } catch {
            toast.error("复制失败，请选中链接手动复制");
          }
        }}
      >
        <Copy />
        复制链接
      </Button>
    </div>
  );
}
