import { Typeset } from "@/components/ui/typeset";
import { CanvasPluginActions } from "./canvas-plugin-actions";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  CanvasToolbarButton,
  CanvasToolbarGroup,
} from "./canvas-toolbar-primitives.tsx";
import {
  memo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { ThemeToggle } from "@/components/controls/theme-controls";
import { Button } from "@/components/ui/button";
import { CanvasGuideDialog } from "./canvas-guide-dialog.tsx";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { CanvasBackgroundMode } from "../runtime/lib/theme.ts";
import {
  creationSection,
  dramaCreationOptions,
  useCreationDefinitions,
} from "./canvas-creation-catalog.ts";
import {
  CanvasLayoutMenu,
  type CanvasLayoutMode,
} from "./canvas-layout-menu.tsx";
import { cinemaKinds, cinemaLabels } from "../cinema-kit/cinema-kit-model.ts";
import {
  Sparkles,
  Drama,
  Shapes,
  Workflow,
  ChevronRight,
  FolderClosed,
  Eraser,
  Keyboard,
  Info,
  MoreHorizontal,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";

import { cinemaIcons } from "../cinema-kit/cinema-icons.ts";

function CanvasCreationTool({
  label,
  children,
  ...props
}: ComponentProps<typeof CanvasToolbarButton> & { label: string }) {
  return (
    <CanvasToolbarButton
      {...props}
      className="canvas-creation-tool"
      data-icon-scale="navigation"
    >
      {children}
      <span className="canvas-creation-label" aria-hidden="true">
        {label}
      </span>
    </CanvasToolbarButton>
  );
}

export type CanvasMoreControl = (options?: {
  shortcuts?: ReactNode;
  projectActions?: {
    onInformation: () => void;
    onCopy?: (trigger: HTMLButtonElement | null) => void;
    settingsOpen: boolean;
    setSettingsOpen: (open: boolean) => void;
    settingsTriggerID: string;
  };
  appearanceInAccount?: boolean;
}) => ReactNode;

type CanvasToolbarProps = {
  toolbox?: { id: string; title: string; insert: () => void }[];
  drama?: boolean;
  showPluginCommands?: boolean;
  header?: ReactNode | ((more: CanvasMoreControl) => ReactNode);
  viewControls?: ReactNode;
  bottomDockWidth?: number;
  compactCreation?: boolean;
  canEdit?: boolean;
  selectedCount: number;
  canvasTool: "select" | "pan";
  canUndo: boolean;
  canRedo: boolean;
  backgroundMode: CanvasBackgroundMode;
  showImageInfo: boolean;
  onCreateNode: (type: string) => void;
  onOpenCharacterStudio?: () => void;
  studioTrigger?: Ref<HTMLButtonElement>;
  layoutScope?: "selection" | "canvas";
  onLayout?: (mode: CanvasLayoutMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onUpload: () => void;
  onBrowseAssets: () => void;
  onOpenAssistant?: () => void;
  assistantOpen?: boolean;
  assistantPanelID?: string;
  assistantTrigger?: Ref<HTMLButtonElement>;
  onDelete: () => void;
  onClear: () => void;
  onCanvasToolChange: (tool: "select" | "pan") => void;
  onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
  onShowImageInfoChange: (show: boolean) => void;
};

// Radix restores the trigger after its exit animation. A press on the new
// card may already own focus and pointer capture by then. Let Escape restore
// the trigger normally when the user has not moved into the canvas.
function keepCanvasFocus(event: Event) {
  if (
    document.activeElement?.closest("[data-canvas-viewport], [role='dialog']")
  )
    event.preventDefault();
}

function CreationMenu({
  triggerRef,
  label,
  icon,
  children,
  disabled,
  side,
}: {
  triggerRef?: Ref<HTMLButtonElement>;
  label: string;
  icon: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  side: "top" | "right";
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <CanvasCreationTool
          ref={triggerRef}
          label={label}
          aria-label={label}
          disabled={disabled}
          // The flyout can cover the expanded label. Open on release, as with keyboard activation.
          onPointerDown={(event) => {
            if (event.button === 0 && !event.ctrlKey) event.preventDefault();
          }}
          onClick={(event) => {
            if (!event.ctrlKey) setOpen((value) => !value);
          }}
        >
          {icon}
          <ChevronRight className="canvas-creation-caret" aria-hidden />
        </CanvasCreationTool>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        align="center"
        sideOffset={side === "right" ? 12 : 8}
        collisionPadding={12}
        onCloseAutoFocus={keepCanvasFocus}
        className="canvas-toolbox-menu"
        aria-label={label}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Selection, history and save status change throughout a drag. Only the controls
// that depend on them should rebuild their menus and pointer handlers.
const CanvasCreationDock = memo(function CanvasCreationDock({
  bottomDock,
  compactDock,
  canEdit,
  onCreateNode,
  drama,
  toolbox,
  onOpenCharacterStudio,
  studioTrigger,
  layoutScope,
  onLayout,
  onBrowseAssets,
  onUpload,
  setCreateOpen,
}: Pick<
  CanvasToolbarProps,
  | "canEdit"
  | "onCreateNode"
  | "toolbox"
  | "drama"
  | "onOpenCharacterStudio"
  | "studioTrigger"
  | "onBrowseAssets"
  | "onUpload"
  | "onLayout"
  | "layoutScope"
> & {
  bottomDock: boolean;
  compactDock: boolean;
  setCreateOpen: (open: boolean) => void;
}) {
  const definitions = useCreationDefinitions();
  const side = bottomDock || compactDock ? "top" : "right";
  const advanced = definitions.filter(
    (def) => creationSection(def.type) === "more",
  );
  const hasCinema = definitions.some((def) => def.type === "director");
  const create = (type: string) => {
    setCreateOpen(false);
    onCreateNode(type);
  };
  const item = ({ type, title, icon }: (typeof definitions)[number]) => (
    <DropdownMenuItem key={type} onSelect={() => create(type)}>
      {icon}
      {title}
    </DropdownMenuItem>
  );
  return (
    <CanvasToolbarGroup
      layout={compactDock ? "grid" : bottomDock ? "row" : "rail"}
      className={compactDock || bottomDock ? undefined : "canvas-creation-rail"}
      data-canvas-no-zoom
      aria-label="画布工具栏"
    >
      {drama && (
        <CreationMenu
          side={side}
          label={compactDock ? "短剧节点" : "添加节点"}
          icon={<Plus />}
          disabled={!canEdit}
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>短剧节点</DropdownMenuLabel>
            {dramaCreationOptions.map(({ type, title, icon }) => (
              <DropdownMenuItem key={type} onSelect={() => create(type)}>
                {icon}
                {title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          {!!toolbox?.length && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>工具箱</DropdownMenuLabel>
              {toolbox.map(({ id, title, insert }) => (
                <DropdownMenuItem key={id} onSelect={insert}>
                  {title}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          )}
        </CreationMenu>
      )}
      {definitions.map((definition) => {
        const { type, title, icon } = definition;
        const section = creationSection(type);
        if (section === "subject" || section === "director") {
          return (
            <CreationMenu
              key={type}
              triggerRef={section === "subject" ? studioTrigger : undefined}
              side={side}
              label={section === "director" ? "3D" : title}
              icon={icon}
              disabled={!canEdit}
            >
              <DropdownMenuGroup>
                {item(definition)}
                {section === "subject" && onOpenCharacterStudio && (
                  <DropdownMenuItem
                    onSelect={() => {
                      setCreateOpen(false);
                      onOpenCharacterStudio();
                    }}
                  >
                    <Drama />
                    角色造型室
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </CreationMenu>
          );
        }
        return section === "direct" ? (
          <CanvasCreationTool
            key={type}
            label={title}
            aria-label={"添加" + title + "节点"}
            disabled={!canEdit}
            onClick={() => create(type)}
          >
            {icon}
          </CanvasCreationTool>
        ) : null;
      })}
      {(hasCinema || advanced.length > 0) && (
        <CreationMenu
          side={side}
          label="更多"
          icon={<Shapes />}
          disabled={!canEdit}
        >
          {hasCinema && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>导演工具箱</DropdownMenuLabel>
              {cinemaKinds.map((kind) => {
                const Icon = cinemaIcons[kind];
                return (
                  <DropdownMenuItem
                    key={kind}
                    onSelect={() => create("cinema_studio:" + kind)}
                  >
                    <Icon />
                    {cinemaLabels[kind]}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuGroup>
          )}
          {hasCinema && advanced.length > 0 && <DropdownMenuSeparator />}
          {advanced.length > 0 && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>更多</DropdownMenuLabel>
              {advanced.map(item)}
            </DropdownMenuGroup>
          )}
        </CreationMenu>
      )}
      <Separator
        orientation={bottomDock && !compactDock ? "vertical" : "horizontal"}
        className={
          bottomDock && !compactDock
            ? "canvas-toolbar-divider"
            : "canvas-dock-divider"
        }
      />
      {onLayout && (
        <CanvasLayoutMenu
          scope={layoutScope}
          side={side}
          onLayout={(mode) => {
            setCreateOpen(false);
            onLayout(mode);
          }}
        >
          <CanvasCreationTool
            label="自动整理"
            aria-label="自动整理"
            disabled={!canEdit || !layoutScope}
          >
            <Workflow />
          </CanvasCreationTool>
        </CanvasLayoutMenu>
      )}
      <CanvasCreationTool
        label="资产库"
        aria-label="从素材库添加"
        disabled={!canEdit}
        onClick={() => {
          setCreateOpen(false);
          onBrowseAssets();
        }}
      >
        <FolderClosed aria-hidden="true" />
      </CanvasCreationTool>
      <CanvasCreationTool
        label="上传"
        aria-label="本地上传"
        disabled={!canEdit}
        onClick={() => {
          setCreateOpen(false);
          onUpload();
        }}
      >
        <Upload />
      </CanvasCreationTool>
    </CanvasToolbarGroup>
  );
});

export function CanvasToolbar({
  header,
  showPluginCommands,
  viewControls,
  bottomDockWidth,
  compactCreation,
  canEdit = true,
  selectedCount,
  canUndo,
  canRedo,
  backgroundMode,
  showImageInfo,
  onCreateNode,
  drama,
  toolbox,
  onOpenCharacterStudio,
  studioTrigger,
  onLayout,
  layoutScope,
  onUndo,
  onRedo,
  onUpload,
  onBrowseAssets,
  onOpenAssistant,
  assistantOpen,
  assistantPanelID,
  assistantTrigger,
  onDelete,
  onClear,
  onBackgroundModeChange,
  onShowImageInfoChange,
}: CanvasToolbarProps) {
  const definitions = useCreationDefinitions();
  const isMobile = useIsMobile();
  const bottomDock = bottomDockWidth !== undefined;
  const compactDock =
    (compactCreation ?? isMobile) || (bottomDock && bottomDockWidth < 940);
  const moreInCreationMenu = bottomDock && bottomDockWidth < 400;
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const dock = (
    <CanvasCreationDock
      bottomDock={bottomDock}
      compactDock={compactDock}
      canEdit={canEdit}
      toolbox={toolbox}
      drama={drama}
      onCreateNode={onCreateNode}
      onOpenCharacterStudio={onOpenCharacterStudio}
      studioTrigger={compactDock ? undefined : studioTrigger}
      layoutScope={layoutScope}
      onLayout={onLayout}
      onBrowseAssets={onBrowseAssets}
      onUpload={onUpload}
      setCreateOpen={setCreateOpen}
    />
  );
  const renderMore: CanvasMoreControl = ({
    shortcuts,
    projectActions,
    appearanceInAccount,
  } = {}) => (
    <CanvasToolbarGroup aria-label="画布操作">
      {projectActions && !shortcuts && !projectActions.settingsOpen ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <CanvasToolbarButton
              ref={moreTrigger}
              data-canvas-more-trigger
              aria-label="更多画布操作"
              title="更多画布操作"
            >
              <MoreHorizontal />
            </CanvasToolbarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={12}
            collisionPadding={12}
            className="canvas-header-more-menu w-32 min-w-0 gap-0 p-1"
            aria-label="更多画布操作"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
          >
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={projectActions.onInformation}>
                项目信息
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!projectActions.onCopy}
                onSelect={() => projectActions.onCopy?.(moreTrigger.current)}
              >
                复制项目
              </DropdownMenuItem>
              {showPluginCommands && <CanvasPluginActions surface="menu" />}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Popover
          open={projectActions?.settingsOpen}
          onOpenChange={projectActions?.setSettingsOpen}
        >
          <PopoverTrigger asChild>
            <CanvasToolbarButton
              ref={moreTrigger}
              data-canvas-more-trigger
              aria-label="更多画布操作"
              title="更多画布操作"
            >
              <MoreHorizontal />
            </CanvasToolbarButton>
          </PopoverTrigger>
          <PopoverContent
            side={bottomDock ? "top" : "bottom"}
            align="end"
            sideOffset={12}
            collisionPadding={12}
            aria-label="更多画布操作"
            onCloseAutoFocus={(event) => {
              if (projectActions && !shortcuts) {
                event.preventDefault();
                requestAnimationFrame(() =>
                  document
                    .getElementById(projectActions.settingsTriggerID)
                    ?.focus(),
                );
              }
            }}
            className="canvas-header-popup w-64 gap-1 p-2"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            data-canvas-wheel-scroll
          >
            {shortcuts && (
              <>
                <div
                  className="flex flex-wrap items-center gap-1"
                  aria-label="画布快捷入口"
                >
                  {shortcuts}
                  {projectActions && (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          projectActions.setSettingsOpen(false);
                          projectActions.onInformation();
                        }}
                      >
                        项目信息
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!projectActions.onCopy}
                        onClick={() => {
                          projectActions.setSettingsOpen(false);
                          projectActions.onCopy?.(moreTrigger.current);
                        }}
                      >
                        复制项目
                      </Button>
                    </>
                  )}
                </div>
                <Separator className="my-1" />
              </>
            )}
            <div className="flex flex-wrap items-center gap-1">
              {[
                {
                  label: "撤销",
                  icon: Undo2,
                  action: onUndo,
                  enabled: canUndo,
                },
                {
                  label: "重做",
                  icon: Redo2,
                  action: onRedo,
                  enabled: canRedo,
                },
              ].map(({ label, icon: Icon, action, enabled }) => (
                <Tooltip key={label}>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      data-size="toolbar-icon"
                      aria-label={label}
                      onClick={action}
                      disabled={!enabled}
                    >
                      <Icon data-icon="inline-start" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">{label}</TooltipContent>
                </Tooltip>
              ))}

              <CanvasGuideDialog kind="shortcuts">
                <Button
                  variant="ghost"
                  size="icon"
                  data-size="toolbar-icon"
                  aria-label="快捷键"
                  title="快捷键"
                >
                  <Keyboard data-icon="inline-start" />
                </Button>
              </CanvasGuideDialog>
            </div>
            <FieldGroup className="gap-2 px-2 py-1">
              {showPluginCommands && <CanvasPluginActions surface="settings" />}
              {!appearanceInAccount && (
                <Field orientation="horizontal">
                  <FieldLabel>主题</FieldLabel>
                  <ThemeToggle />
                </Field>
              )}
              <Field>
                <FieldLabel>画布背景</FieldLabel>
                <ToggleGroup
                  type="single"
                  value={backgroundMode}
                  onValueChange={(value) => {
                    if (value)
                      onBackgroundModeChange(value as CanvasBackgroundMode);
                  }}
                  aria-label="画布背景"
                >
                  <ToggleGroupItem value="dots">点阵</ToggleGroupItem>
                  <ToggleGroupItem value="lines">网格</ToggleGroupItem>
                  <ToggleGroupItem value="blank">无背景</ToggleGroupItem>
                </ToggleGroup>
              </Field>
              <Field orientation="horizontal">
                <FieldLabel htmlFor="canvas-image-info">
                  <Info />
                  图片信息
                </FieldLabel>
                <Switch
                  id="canvas-image-info"
                  checked={showImageInfo}
                  onCheckedChange={onShowImageInfoChange}
                />
              </Field>
            </FieldGroup>
            <Separator className="my-1" />
            {definitions
              .filter((item) => creationSection(item.type) === "settings")
              .map((definition) => (
                <Button
                  key={definition.type}
                  variant="ghost"
                  className="w-full justify-start"
                  disabled={!canEdit}
                  onClick={() => onCreateNode(definition.type)}
                >
                  {definition.icon}添加{definition.title}节点
                </Button>
              ))}
            <Button
              variant="destructive"
              className="w-full justify-start"
              disabled={!canEdit || !selectedCount}
              onClick={onDelete}
            >
              <Trash2 />
              删除选中
            </Button>
            <Button
              variant="destructive"
              className="w-full justify-start"
              disabled={!canEdit}
              onClick={onClear}
            >
              <Eraser />
              清空画布
            </Button>
          </PopoverContent>
        </Popover>
      )}
    </CanvasToolbarGroup>
  );
  const creationMenu = (
    <Popover open={createOpen} onOpenChange={setCreateOpen}>
      <PopoverTrigger asChild>
        <CanvasToolbarButton
          ref={studioTrigger}
          aria-label="添加节点"
          className="size-(--ui-control-size-touch)"
          disabled={!canEdit}
        >
          <Plus />
        </CanvasToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        collisionPadding={12}
        className="canvas-mobile-create-menu w-auto max-w-[calc(100dvw-24px)]"
        aria-label="添加画布节点和素材"
        onCloseAutoFocus={keepCanvasFocus}
        data-canvas-no-zoom
      >
        {dock}
        {moreInCreationMenu && renderMore()}
      </PopoverContent>
    </Popover>
  );
  return (
    <div
      className="canvas-controls-layout"
      data-canvas-controls
      data-bottom-dock={bottomDock || undefined}
    >
      <header className="canvas-control-header" data-canvas-no-zoom>
        {typeof header === "function" ? (
          (header(renderMore) ?? (!bottomDock && renderMore()))
        ) : (
          <>
            {header}
            {!bottomDock && renderMore()}
          </>
        )}
      </header>
      {!bottomDock && !compactDock && (
        <div className="canvas-action-dock">{dock}</div>
      )}
      <footer className="canvas-control-footer" data-canvas-no-zoom>
        <div className="flex min-w-0 items-center gap-1">
          {viewControls}
          {!bottomDock && compactDock && creationMenu}
        </div>
        {bottomDock && (
          <div className="canvas-bottom-creation flex items-center gap-1">
            {compactDock ? creationMenu : dock}
            {!moreInCreationMenu && renderMore()}
          </div>
        )}
        <CanvasToolbarGroup
          appearance="plain"
          className={assistantOpen ? "invisible" : undefined}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={onOpenAssistant ? undefined : 0}
                aria-label={onOpenAssistant ? undefined : "AI 对话暂不可用"}
              >
                <Button
                  type="button"
                  size={isMobile ? "icon" : "lg"}
                  data-size={isMobile ? "icon-round" : "pill"}
                  variant="secondary"
                  data-canvas-conversation-trigger
                  aria-label="与 AI 对话"
                  aria-expanded={assistantOpen}
                  aria-controls={
                    assistantPanelID ??
                    (assistantOpen ? "canvas-conversation-panel" : undefined)
                  }
                  ref={assistantTrigger}
                  onClick={onOpenAssistant}
                  disabled={!onOpenAssistant}
                  className="canvas-conversation-launcher max-md:size-(--ui-control-size-touch)"
                >
                  <Sparkles data-icon="inline-start" />
                  {!isMobile && <Typeset as="span">与 AI 对话</Typeset>}
                </Button>
              </span>
            </TooltipTrigger>
            {!assistantOpen && (
              <TooltipContent side="top">
                {onOpenAssistant ? "与 AI 对话" : "AI 对话暂不可用"}
              </TooltipContent>
            )}
          </Tooltip>
        </CanvasToolbarGroup>
      </footer>
    </div>
  );
}
