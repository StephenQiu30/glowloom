import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import { DramaThumbnail } from "./drama-thumbnail";
import { appearanceLabels } from "./drama-production";
import {
  Check,
  Grid2X2,
  List,
  MapPin,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  UserRound,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@/components/ui/input-group";
import { canvasOriginalFile } from "./lib/canvas-original-download";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  CanvasNodeThumbnail,
  CanvasNodeThumbnailProvider,
} from "@/components/canvas-editor/search/canvas-node-search";
import { canvasSearchDescription } from "@/components/canvas-editor/search/canvas-node-search-state";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import { isEmptyCanvasMedia } from "@/components/canvas-editor/lib/canvas-media-source";
import {
  dramaData,
  assetVariant,
} from "@/components/canvas-editor/lib/drama-document";

export function StoryboardViewSwitch({
  assets = false,
  grid,
  onChange,
}: {
  assets?: boolean;
  grid: boolean;
  onChange: (grid: boolean) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      spacing={0}
      className="rounded-lg bg-background p-0.5"
      aria-label={assets ? "切换资产库视图" : "切换故事板视图"}
      value={grid ? "grid" : "list"}
      onValueChange={(value) => {
        if (value) onChange(value === "grid");
      }}
    >
      <ToggleGroupItem
        aria-label={assets ? "资产列表" : "列表视图"}
        title="列表视图"
        value="list"
      >
        <List />
      </ToggleGroupItem>
      <ToggleGroupItem
        aria-label={assets ? "资产平铺" : "平铺视图"}
        title="平铺视图"
        value="grid"
      >
        <Grid2X2 />
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

function appearance(node: CanvasNodeData) {
  const data = dramaData(node);
  return data && data.kind !== "board"
    ? [assetVariant(data), appearanceLabels(data.episodes)]
        .filter(Boolean)
        .join(" · ")
    : "";
}

export function StoryboardAssets({
  embedded = false,
  projectID,
  assets,
  connected,
  disabled,
  onConnect,
  onPick,
}: {
  onPick?: (id: string) => void;
  embedded?: boolean;
  projectID: string;
  assets: CanvasNodeData[];
  connected: ReadonlySet<string>;
  disabled: boolean;
  onConnect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [grid, setGrid] = useState(false);
  const mobile = useIsMobile();
  const [visibility, setOpen] = useState<boolean>();
  const open = visibility ?? (!embedded || !mobile);
  const term = query.trim().toLocaleLowerCase();
  const visible = assets.filter(
    (n) =>
      !term ||
      n.title.toLocaleLowerCase().includes(term) ||
      (embedded && appearance(n).toLocaleLowerCase().includes(term)) ||
      canvasSearchDescription(n).toLocaleLowerCase().includes(term),
  );
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <aside
        aria-label="制作资产库"
        className={cn(
          "flex min-h-0 min-w-0 flex-col rounded-xl",
          embedded
            ? "bg-card p-3 @2xl/board:col-span-2 @5xl/board:col-span-1 @5xl/board:w-[clamp(15rem,24cqw,21.25rem)] @5xl/board:data-[state=closed]:w-fit"
            : "bg-muted p-2 md:col-span-2 xl:col-span-1 xl:w-60 xl:data-[state=closed]:w-fit",
        )}
      >
        <div className="flex items-center gap-1">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={open ? "收起制作资产库" : "展开制作资产库"}
            >
              {open ? <PanelLeftClose /> : <PanelLeftOpen />}
            </Button>
          </CollapsibleTrigger>
          <Typeset
            as="h3"
            className={cn(
              "mr-auto text-sm font-medium",
              !open && (embedded ? "@5xl/board:sr-only" : "xl:sr-only"),
            )}
          >
            制作资产库
          </Typeset>
          {open && (
            <StoryboardViewSwitch assets grid={grid} onChange={setGrid} />
          )}
        </div>
        <CollapsibleContent
          className={cn(
            "min-h-0 overflow-auto overscroll-contain",
            embedded ? "@max-5xl/board:max-h-40" : "max-xl:max-h-44",
          )}
          data-canvas-wheel-scroll
        >
          {!assets.length ? (
            <Typeset variant="caption" className="p-2 leading-relaxed">
              角色和场景添加图片后，可在此引用。
            </Typeset>
          ) : (
            <>
              <InputGroup className="my-2">
                <InputGroupAddon>
                  <Search />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  aria-label="搜索资产库"
                  placeholder="搜索角色、场景"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </InputGroup>
              {!visible.length && (
                <Typeset variant="caption" role="status" className="p-2">
                  未找到匹配的资产
                </Typeset>
              )}
              <CanvasNodeThumbnailProvider projectID={projectID}>
                <div
                  className={cn(
                    "grid gap-1",
                    grid
                      ? "grid-cols-[repeat(auto-fill,minmax(96px,1fr))]"
                      : "grid-cols-1",
                  )}
                >
                  {visible.map((asset) => {
                    const linked = connected.has(asset.id);
                    const missing = embedded && !canvasOriginalFile(asset);
                    const data = dramaData(asset);
                    const Icon =
                      data?.kind === "character" ? UserRound : MapPin;
                    const variant =
                      embedded && data && data.kind !== "board"
                        ? assetVariant(data)
                        : "";
                    const description = embedded ? appearance(asset) : "";
                    const name = variant
                      ? asset.title + " · " + variant
                      : asset.title;
                    const fill =
                      missing && !!onPick && isEmptyCanvasMedia(asset);
                    return (
                      <Button
                        key={asset.id}
                        title={
                          asset.title + " · " + canvasSearchDescription(asset)
                        }
                        className={cn(
                          "relative h-auto w-full min-w-0 justify-start p-1",
                          grid && "flex-col",
                        )}
                        size="sm"
                        variant="ghost"
                        aria-label={
                          linked
                            ? "已引用" + name
                            : fill
                              ? "为" + name + "添加图片"
                              : (missing ? "待配图" : "引用") + name
                        }
                        disabled={disabled || linked || (missing && !fill)}
                        onClick={() =>
                          fill ? onPick?.(asset.id) : onConnect(asset.id)
                        }
                      >
                        <span
                          className={cn(
                            "relative flex shrink-0 overflow-hidden rounded-md bg-background",
                            grid ? "aspect-video w-full" : "size-9",
                          )}
                        >
                          {embedded ? (
                            <DramaThumbnail
                              projectID={projectID}
                              node={asset}
                              fallback={<Icon />}
                            />
                          ) : (
                            <CanvasNodeThumbnail
                              node={asset}
                              fallback={<Icon />}
                            />
                          )}
                        </span>
                        <span
                          className={cn(
                            "grid min-w-0 gap-0.5 text-left",
                            grid ? "w-full" : "mr-auto",
                          )}
                        >
                          <Typeset as="span" className="truncate">
                            {asset.title}
                          </Typeset>
                          {description && (
                            <Typeset
                              as="span"
                              variant="caption"
                              title={description}
                              className="truncate"
                            >
                              {description}
                            </Typeset>
                          )}
                        </span>
                        <span
                          className={cn(
                            "flex items-center justify-center rounded-full",
                            grid && "absolute top-2 right-2 bg-background p-1",
                          )}
                        >
                          {linked ? (
                            <Check />
                          ) : missing ? (
                            <Typeset as="span" className="text-xs">
                              {fill ? "添加图片" : "待配图"}
                            </Typeset>
                          ) : (
                            <Plus />
                          )}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </CanvasNodeThumbnailProvider>
            </>
          )}
        </CollapsibleContent>
      </aside>
    </Collapsible>
  );
}
