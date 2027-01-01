import { Typeset } from "@/components/ui/typeset";
import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ClipboardList,
  Download,
  Film,
  GalleryHorizontalEnd,
  Grid2X2,
  Maximize2,
  Plus,
  Video,
  X,
  ListChecks,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardContent,
  CardAction,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  StoryboardAssets,
  StoryboardViewSwitch,
} from "./drama-storyboard-assets";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogClose,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { toast } from "@/components/feedback/notification";
import {
  ClipTile,
  ClipMenu,
  Preview,
  clipLabel,
  clipText,
  mediaKey,
  duration,
  exportList,
} from "./drama-storyboard-clips";
import {
  canvasOriginalFile,
  downloadCanvasOriginal,
} from "./lib/canvas-original-download";
import { isFixedCanvasMedia } from "@/components/canvas-editor/lib/canvas-media-source";
import { useCanvasPreviewOnly } from "@/components/canvas-editor/lib/canvas-media-context";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import type { CanvasYjsLiveSession } from "./yjs-live-session";
import {
  boardClips,
  dramaData,
  editBoard,
  type BoardAction,
} from "./drama-nodes";
import { writableDramaGraph, saveDramaGraph } from "./drama-workspace";

type BoardProps = {
  stage?: {
    initialClip?: string;
    grid: boolean;
    onGrid: (grid: boolean) => void;
    pickImage: (id: string) => void;
    writable: boolean;
    toolbar?: HTMLElement | null;
    onClip: (id: string) => void;
    heading: ReactNode;
    renderCut: (selection: ReadonlySet<string> | null) => ReactNode;
  };
  projectID: string;
  client: CanvasYjsLiveSession;
  graph: CanvasEditorState;
  boardID: string;
  mediaNodes: readonly CanvasNodeData[];
  selected: boolean;
  renderInput: (id: string) => ReactNode;
  pickVideo: (id: string) => void;
  reading: boolean;
  connectImage: (sourceID: string, targetID: string, boardID: string) => void;
};
export function DramaStoryboard({
  stage,
  projectID,
  client,
  graph,
  boardID,
  mediaNodes,
  selected,
  renderInput,
  pickVideo,
  reading,
  connectImage,
}: BoardProps) {
  const [activeID, setActive] = useState(stage?.initialClip ?? "");
  function setActiveID(id: string) {
    setActive(id);
    stage?.onClip(id);
  }
  const [expanded, setFull] = useState(false);
  const full = !!stage || expanded;
  const [expandedGrid, setFullGrid] = useState(false);
  const fullGrid = stage?.grid ?? expandedGrid;
  const [batch, setBatch] = useState<Set<string> | null>(null);
  const fullButton = useRef<HTMLButtonElement>(null);
  const previewOnly = useCanvasPreviewOnly();
  const timeline = useRef<HTMLDivElement>(null);
  const data = dramaData(graph.nodes.find((n) => n.id === boardID));
  const [durations, setDurations] = useState<Record<string, number>>({});
  const clips = boardClips(graph, boardID).map((node) => {
    const key = mediaKey(node);
    const ms = key && durations[key];
    return ms
      ? { ...node, metadata: { ...node.metadata, durationMs: ms } }
      : node;
  });
  function measure(node: CanvasNodeData, seconds: number) {
    const key = mediaKey(node);
    if (!key || !Number.isFinite(seconds) || seconds <= 0) return;
    const ms = Math.round(seconds * 1000);
    setDurations((prev) => (prev[key] === ms ? prev : { ...prev, [key]: ms }));
  }
  const current = Math.max(
    0,
    clips.findIndex((clip) => clip.id === activeID),
  );
  useLayoutEffect(() => {
    if (!activeID) return;
    const strip = timeline.current;
    const item = strip?.querySelector("[aria-pressed=true]");
    item?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeID, full, fullGrid, current]);
  if (data?.kind !== "board") return null;
  const view = client.getSnapshot();
  const writable =
    view.connected &&
    view.writable &&
    !view.migration &&
    !previewOnly &&
    (stage?.writable ?? true);
  const clip = clips[current];
  const selection = full && writable && clip && batch ? batch : null;
  const checked = clips.filter((item) => selection?.has(item.id));
  function selectBatch(id: string) {
    setBatch((prev) => {
      if (!prev) return null;
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const checkboxFor = (item: CanvasNodeData, index: number) =>
    selection && (
      <Checkbox
        className="bg-background"
        aria-label={"选择" + clipLabel(index)}
        checked={selection.has(item.id)}
        onCheckedChange={() => selectBatch(item.id)}
      />
    );
  const single = data.layout === "single";
  const grid = !single && !full;
  const videos = new Map(
    mediaNodes
      .filter((n) => n.type === "video")
      .map((n) => [n.id, n.metadata?.content]),
  );
  const others = graph.nodes.filter(
    (n) => n.type === "video" && !clips.some((c) => c.id === n.id),
  );
  const assets = graph.nodes.filter(
    (n) =>
      n.type === "image" && dramaData(n) && (stage || canvasOriginalFile(n)),
  );
  function edit(action: BoardAction) {
    if (!writable) return;
    try {
      const source = writableDramaGraph(client);
      if (action.type === "copy" && !client.inputs.canUpdateComposer(action.id))
        throw new Error("请先完成片段提示词输入");
      const result = editBoard(source, boardID, action);
      saveDramaGraph(client, result.graph);
      if (action.type !== "layout") setActiveID(result.id);
      if (action.type === "detachMany") setBatch(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "片段未能保存");
    }
  }
  const add = writable && (
    <Button
      size="sm"
      variant="secondary"
      onClick={() => edit({ type: "append" })}
    >
      <Plus data-icon="inline-start" />
      新增片段
    </Button>
  );
  const attach = writable && others.length > 0 && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost">
          <Video data-icon="inline-start" />
          关联视频
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-canvas-shortcuts-ignore>
        <DropdownMenuGroup>
          {others.map((other) => (
            <DropdownMenuItem
              key={other.id}
              onSelect={() => edit({ type: "attach", videoID: other.id })}
            >
              {other.title}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const exportMenu = !previewOnly && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" disabled={!clips.length}>
          <Download data-icon="inline-start" />
          导出
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-canvas-shortcuts-ignore>
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => exportList(clips)}>
            <ClipboardList />
            分镜清单
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!clip || !canvasOriginalFile(clip)}
            onSelect={() =>
              void downloadCanvasOriginal(clip, projectID).catch(() =>
                toast.error("视频原件暂不可下载"),
              )
            }
          >
            <Video />
            当前片段视频
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const strip = (tiled: boolean) => (
    <div
      ref={timeline}
      aria-label="分镜片段"
      role="group"
      data-canvas-wheel-scroll
      className={cn(
        "gap-3 overflow-auto overscroll-contain p-2",
        tiled
          ? "grid min-h-0 flex-1 auto-rows-min grid-cols-3"
          : "flex shrink-0 items-center",
      )}
    >
      {clips.map((item, index) => (
        <ClipTile
          clip={item}
          index={index}
          key={item.id}
          total={clips.length}
          source={videos.get(item.id)}
          onDuration={(seconds) => measure(item, seconds)}
          active={index === current}
          grid={tiled}
          edit={writable && !selection ? edit : undefined}
          checkbox={checkboxFor(item, index)}
          select={() => {
            if (selection) return selectBatch(item.id);
            setActiveID(item.id);
            if (tiled) setFull(true);
          }}
        />
      ))}
      {!selection && add}
    </div>
  );
  const preview = (item: CanvasNodeData) => (
    <Preview
      key={item.id}
      clip={item}
      source={videos.get(item.id)}
      onDuration={(seconds) => measure(item, seconds)}
      onPick={writable && !selection ? () => pickVideo(item.id) : undefined}
    />
  );
  const prompt = (item: CanvasNodeData, index: number) => {
    if (!writable || selection || (stage && isFixedCanvasMedia(item)))
      return (
        <Typeset
          variant="muted"
          className="min-h-20 rounded-xl bg-muted p-3 whitespace-pre-wrap"
        >
          {clipText(item) ||
            (isFixedCanvasMedia(item) ? "已导入视频" : "暂无提示词")}
        </Typeset>
      );
    // One active composer per video. Other cards only read their own saved draft.
    if (index === current && (full || selected)) return renderInput(item.id);
    return (
      <Button
        variant="ghost"
        aria-label={"编辑" + clipLabel(index) + "提示词"}
        className="h-full min-h-20 flex-1 items-start justify-start rounded-xl bg-muted p-4 text-left whitespace-pre-wrap text-muted-foreground"
        onClick={() => {
          setActiveID(item.id);
          setFull(true);
        }}
      >
        <span className="line-clamp-6">
          {clipText(item) || "编辑分镜提示词"}
        </span>
      </Button>
    );
  };
  const editor = clip ? (
    <div
      className={cn(
        "grid min-h-0 flex-1 gap-3 overflow-auto overscroll-contain",
        stage
          ? "auto-rows-max grid-cols-1 rounded-xl @2xl/board:grid-cols-[minmax(320px,1.6fr)_minmax(210px,1fr)] @2xl/board:grid-rows-[auto_minmax(0,1fr)] @5xl/board:grid-cols-[auto_minmax(360px,1.75fr)_minmax(240px,1fr)] @5xl/board:grid-rows-1"
          : full
            ? "grid-cols-1 max-md:auto-rows-max md:grid-cols-[minmax(330px,1.3fr)_1fr] md:grid-rows-[auto_minmax(0,1fr)] xl:grid-cols-[auto_minmax(420px,1fr)_minmax(300px,1fr)] xl:grid-rows-1"
            : "grid-cols-[1.6fr_1fr]",
      )}
      data-canvas-wheel-scroll
    >
      {full && (
        <StoryboardAssets
          embedded={!!stage}
          onPick={stage?.pickImage}
          projectID={projectID}
          assets={assets}
          connected={
            new Set(
              graph.connections
                .filter((e) => e.toNodeId === clip.id)
                .map((e) => e.fromNodeId),
            )
          }
          disabled={
            !writable || reading || !!selection || isFixedCanvasMedia(clip)
          }
          onConnect={(id) => connectImage(id, clip.id, boardID)}
        />
      )}
      <div
        className={cn(
          "flex min-w-0 flex-col gap-1.5 overflow-auto",
          stage
            ? "rounded-xl bg-card p-4 @max-2xl/board:overflow-visible"
            : full && "max-md:overflow-visible",
        )}
        data-drama-prompt={stage ? "" : undefined}
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
      >
        <div className="flex items-center gap-2 px-1">
          <Badge variant="secondary">{clipLabel(current)}</Badge>
          <Typeset as="span" variant="caption" className="truncate">
            {clip.title}
          </Typeset>
        </div>
        {prompt(clip, current)}
      </div>
      <div
        className={cn(
          "min-h-36 min-w-0",
          stage
            ? "rounded-xl bg-card p-3 @max-2xl/board:h-52"
            : full && "max-md:h-52",
        )}
      >
        {preview(clip)}
      </div>
    </div>
  ) : (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Film />
        </EmptyMedia>
        <EmptyTitle>暂无片段</EmptyTitle>
      </EmptyHeader>
      {add}
    </Empty>
  );

  const viewSwitch = (
    <StoryboardViewSwitch
      grid={fullGrid}
      onChange={stage?.onGrid ?? setFullGrid}
    />
  );
  const tools = (
    <div className="flex flex-wrap items-center gap-1 max-md:order-last max-md:w-full">
      {!selection && (
        <>
          {writable && !!clip && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setBatch(new Set())}
            >
              <ListChecks data-icon="inline-start" />
              批量
            </Button>
          )}
          {attach}
          {exportMenu}
        </>
      )}
      {selection && (
        <>
          <Label className="gap-1.5">
            <Checkbox
              checked={
                checked.length === clips.length ||
                (checked.length ? "indeterminate" : false)
              }
              onCheckedChange={(all) =>
                setBatch(new Set(all ? clips.map((item) => item.id) : []))
              }
            />
            全选
          </Label>
          <Button
            variant="ghost"
            size="sm"
            disabled={!checked.length}
            onClick={() => exportList(clips, selection)}
          >
            导出清单
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!checked.length}
            title="保留画布中的原视频"
            onClick={() =>
              edit({
                type: "detachMany",
                ids: checked.map((item) => item.id),
              })
            }
          >
            移除关联（{checked.length}）
          </Button>
          <Button variant="outline" size="sm" onClick={() => setBatch(null)}>
            取消
          </Button>
        </>
      )}
    </div>
  );
  const editingContent = !full ? null : fullGrid && clip ? (
    <div
      ref={timeline}
      role="group"
      aria-label="平铺分镜"
      data-canvas-wheel-scroll
      className="grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(min(380px,100%),1fr))] gap-4 overflow-auto overscroll-contain p-1"
    >
      {clips.map((item, index) => (
        <Card
          key={item.id}
          size="sm"
          className={cn(
            "min-w-0",
            (selection ? selection.has(item.id) : index === current) &&
              "ring-foreground",
          )}
        >
          <CardHeader>
            <CardTitle className="flex min-w-0 items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                aria-label={clipLabel(index)}
                aria-pressed={index === current}
                onClick={() =>
                  selection ? selectBatch(item.id) : setActiveID(item.id)
                }
              >
                {clipLabel(index)}
              </Button>
              <Typeset as="span" variant="caption" className="truncate">
                {item.title}
              </Typeset>
              <Typeset as="span" variant="caption">
                {duration(item)}
              </Typeset>
            </CardTitle>
            <CardAction>
              {selection
                ? checkboxFor(item, index)
                : writable && (
                    <ClipMenu
                      clip={item}
                      index={index}
                      total={clips.length}
                      edit={edit}
                    />
                  )}
            </CardAction>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="h-52">{preview(item)}</div>
            {prompt(item, index)}
          </CardContent>
        </Card>
      ))}
      {!selection && add}
    </div>
  ) : (
    <>
      {editor}
      {stage && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t px-2 pt-2">
          {tools}
          {stage.renderCut(selection)}
        </div>
      )}
      {clip && strip(false)}
    </>
  );
  if (stage) {
    const navigation = (
      <>
        {stage.heading}
        {viewSwitch}
      </>
    );
    return (
      <section
        aria-label="分镜编辑区"
        className="@container/board flex size-full min-h-0 min-w-0 flex-col gap-2 overflow-hidden px-2 pb-2"
      >
        {stage.toolbar ? (
          createPortal(navigation, stage.toolbar)
        ) : (
          <div className="flex items-center gap-2">{navigation}</div>
        )}
        {fullGrid && clip && (
          <div className="flex flex-wrap items-center justify-between gap-1">
            {tools}
            {stage.renderCut(selection)}
          </div>
        )}
        {editingContent}
      </section>
    );
  }
  return (
    <div
      className="flex size-full min-h-0 flex-col gap-2 overflow-hidden rounded-[inherit] bg-card p-3 text-card-foreground"
      data-canvas-no-zoom
      data-canvas-shortcuts-ignore
      onPointerDown={(event) => {
        if (
          (event.target as Element).closest(
            'button,input,textarea,video,[contenteditable], [role="menuitem"]',
          )
        )
          event.stopPropagation();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" disabled={!writable}>
              {single ? (
                <GalleryHorizontalEnd data-icon="inline-start" />
              ) : (
                <Grid2X2 data-icon="inline-start" />
              )}
              {single ? "单片段模式" : "平铺模式"}
              <ChevronDown data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent data-canvas-shortcuts-ignore>
            <DropdownMenuRadioGroup
              value={data.layout}
              onValueChange={(layout) =>
                edit({
                  type: "layout",
                  layout: layout === "grid" ? "grid" : "single",
                })
              }
            >
              <DropdownMenuRadioItem value="single">
                单片段模式
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="grid">
                平铺模式
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Typeset as="span" variant="caption" className="mr-auto">
          {clips.length} 个片段
        </Typeset>
        {attach}
        {exportMenu}
        <Button
          ref={fullButton}
          variant="ghost"
          size="sm"
          onClick={() => setFull(true)}
        >
          <Maximize2 data-icon="inline-start" />
          全屏编辑
        </Button>
      </div>
      {!full && (
        <>
          {(!grid || !clip) && editor}
          {clip && strip(grid)}
        </>
      )}
      <Dialog
        open={full}
        onOpenChange={(next) => {
          setFull(next);
          if (!next) {
            setBatch(null);
            setFullGrid(false);
          }
        }}
      >
        <DialogContent
          data-canvas-shortcuts-ignore
          data-canvas-no-zoom
          showCloseButton={false}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const tile = timeline.current?.querySelector<HTMLButtonElement>(
              "[aria-pressed=true]",
            );
            (grid ? (tile ?? fullButton.current) : fullButton.current)?.focus({
              preventScroll: true,
            });
          }}
          className="flex h-[calc(100dvh-2rem)] flex-col gap-3 overflow-hidden bg-background p-3 sm:max-w-[calc(100vw-2rem)] sm:p-4"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <DialogHeader className="flex-row flex-wrap items-center gap-2">
            <DialogTitle className="mr-auto shrink-0">分镜编辑</DialogTitle>
            <DialogDescription className="sr-only">
              编辑片段提示词、调整顺序或预览视频。
            </DialogDescription>
            {viewSwitch}
            {tools}
            <DialogClose asChild>
              <Button variant="ghost" size="icon-sm" aria-label="关闭分镜编辑">
                <X />
              </Button>
            </DialogClose>
          </DialogHeader>
          {full && editingContent}
        </DialogContent>
      </Dialog>
    </div>
  );
}
