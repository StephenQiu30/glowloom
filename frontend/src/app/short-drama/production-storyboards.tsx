"use client";
import { Typeset } from "@/components/ui/typeset";
import { useId, useState, type ReactNode } from "react";
import {
  ChevronLeft,
  Ellipsis,
  Frame,
  Pencil,
  Plus,
  Video,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  EpisodeTile,
  type EpisodeTileData,
  type StoryboardEntry,
} from "./episode-tile";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { Input } from "@/components/ui/input";
import { ContentState } from "@/components/layout/content-state";
import { DramaThumbnail } from "@/components/canvas/drama-thumbnail";
import { useTimelineMedia } from "@/components/canvas/timeline/use-timeline-media";
import {
  newProductionBoard,
  productionBoards,
  saveBoardDetails,
  boardSources,
  type ProductionBoard,
} from "@/components/canvas/drama-production";
import { DramaStoryboard } from "@/components/canvas/drama-storyboard";
import {
  saveDramaGraph,
  writableDramaGraph,
} from "@/components/canvas/drama-workspace";
import type { DramaStageContext } from "@/components/canvas/yjs-workspace";
import { StoryboardCut } from "./storyboard-cut";
import { useProductionMedia } from "./production-media";
import styles from "./project-workspace.module.css";

type Episode = API.Episode & { id: string };
type Props = {
  scene: DramaStageContext;
  projectID: string;
  version?: string;
  episodes: Episode[];
  boardID?: string;
  clipID?: string;
  grid: boolean;
  onGrid: (grid: boolean) => void;
  toolbar: HTMLElement | null;
  locked: boolean;
  onBoard: (board?: ProductionBoard, clip?: string) => void;
  onTimeline: (id: string) => void;
  onCanvas: (id: string) => void;
  onScript: () => void;
  detail: boolean;
  renderEpisodes: (
    entry: (episode: API.Episode) => StoryboardEntry,
    create: ReactNode,
  ) => ReactNode;
};

type BoardForm = {
  board?: ProductionBoard;
  name: string;
  episode: string;
  epoch: string | null;
};

export function ProductionStoryboards(props: Props) {
  const { scene, boardID, onBoard, episodes, version, locked } = props;
  const boards = productionBoards(scene.graph);
  const [form, setForm] = useState<BoardForm>();
  const [error, setError] = useState("");
  const id = useId();
  const bound = (board: ProductionBoard) =>
    version && board.episode?.version === version
      ? episodes.find((e) => e.id === board.episode?.id)
      : undefined;
  const episodeTitle = (episode: API.Episode) =>
    episode.title || "第 " + episode.seq_no + " 集";
  function title(board: ProductionBoard) {
    const episode = bound(board);
    if (episode)
      return episodeTitle(episode) === board.title
        ? board.title
        : episodeTitle(episode) + " · " + board.title;
    return "第 " + (boards.indexOf(board) + 1) + " 集：" + board.title;
  }
  function openForm(board?: ProductionBoard, episode?: API.Episode) {
    setError("");
    setForm({
      board,
      name: board?.title ?? (episode ? episodeTitle(episode) : "分镜故事板"),
      episode: episode?.id || boundFor(board),
      epoch: scene.client.getDocumentEpoch(),
    });
  }
  function boundFor(board?: ProductionBoard) {
    return board ? bound(board)?.id || (board.episode ? "previous" : "") : "";
  }
  function submit() {
    if (!form || !scene.writable || locked) return;
    try {
      if (!form.epoch || form.epoch !== scene.client.getDocumentEpoch())
        throw new Error("画布已变化，请重新打开");
      const graph = writableDramaGraph(scene.client);
      if (
        form.episode &&
        form.episode !== "previous" &&
        (!version || !episodes.some((e) => e.id === form.episode))
      )
        throw new Error("剧本分集已变化，请重新选择");
      const origin =
        form.episode === "previous"
          ? form.board?.episode
          : form.episode && version
            ? { id: form.episode, version }
            : undefined;
      const next = form.board
        ? {
            id: form.board.id,
            graph: saveBoardDetails(graph, form.board, form.name, origin),
          }
        : newProductionBoard(graph, form.name, origin);
      saveDramaGraph(scene.client, next.graph);
      setForm(undefined);
      if (!form.board || boardID)
        onBoard(
          productionBoards(next.graph).find((b) => b.id === next.id),
          props.clipID,
        );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法保存分集");
    }
  }
  const active = boards.find((board) => board.id === boardID);
  const menu = (board: ProductionBoard) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          aria-label={board.title + "剧集操作"}
          variant="ghost"
          disabled={locked}
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuItem
            onSelect={() => openForm(board)}
            disabled={!scene.writable}
          >
            <Pencil />
            编辑分集名
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => props.onCanvas(board.id)}>
            <Frame />
            去画布中编辑
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const link = (
    <Button
      size="sm"
      variant="ghost"
      aria-label="返回列表"
      disabled={locked}
      onClick={() => onBoard()}
    >
      <ChevronLeft data-icon="inline-start" />
      <span className="@max-2xl/stage:sr-only">返回列表</span>
    </Button>
  );
  // A confirmed episode and its canvas board are one editing destination.
  // Keep every other board visible, including older versions and concurrent duplicates.
  const linked = new Map<string, ProductionBoard>();
  const independent = boards.filter((board) => {
    const episode = bound(board);
    if (!episode || linked.has(episode.id)) return true;
    linked.set(episode.id, board);
    return false;
  });
  function tile(board: ProductionBoard): EpisodeTileData {
    return {
      title: title(board),
      cover: board.cover && (
        <DramaThumbnail
          projectID={props.projectID}
          node={board.cover}
          fallback={<Video />}
        />
      ),
      status: !board.ready
        ? "待生成"
        : board.ready === board.clips.length
          ? "已就绪"
          : "制作中",
      summary: (
        <>
          角色 {board.roles} · 场景 {board.scenes} · 分镜视频 {board.ready}/
          {board.clips.length}
        </>
      ),
      menu: (
        <>
          {board.episode && !bound(board) && (
            <Typeset as="span" variant="caption" className="truncate">
              原剧本版本
            </Typeset>
          )}
          {menu(board)}
        </>
      ),
      onOpen: () => onBoard(board),
      disabled: locked,
    };
  }
  const create = scene.writable && (
    <Button
      variant={version ? "secondary" : "default"}
      disabled={locked}
      onClick={() => openForm()}
    >
      <Plus data-icon="inline-start" />
      {version ? "新建故事板" : "新增一集"}
    </Button>
  );
  const options = episodes.filter(
    (e) =>
      !boards.some((b) => b.id !== form?.board?.id && bound(b)?.id === e.id),
  );
  return (
    <>
      {boardID ? (
        active ? (
          <BoardEditor
            key={active.id}
            {...props}
            board={active}
            heading={
              <>
                {link}
                <OptionSelect
                  label="切换分镜集数"
                  size="sm"
                  className="max-w-56 min-w-0"
                  value={active.id}
                  options={boards.map((b) => ({
                    value: b.id,
                    label: title(b),
                  }))}
                  onValueChange={(value) =>
                    onBoard(boards.find((b) => b.id === value))
                  }
                  disabled={locked}
                />
                {menu(active)}
              </>
            }
          />
        ) : (
          <ContentState title="故事板已移除或不在当前画布" actions={link} />
        )
      ) : (
        <div className="grid min-w-0 gap-8 p-4 @2xl/stage:px-8 @2xl/stage:py-8 @5xl/stage:px-12">
          {!version && (
            <div className="flex flex-wrap items-end justify-between gap-3">
              <header className={styles.documentHeading}>
                <Typeset as="h2" className="text-2xl font-semibold">
                  分镜
                </Typeset>
                <Typeset variant="caption" className="mt-2">
                  共 {boards.length} 集
                </Typeset>
              </header>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={props.onScript}
                >
                  打开剧本
                </Button>
                {create}
              </div>
            </div>
          )}
          {props.renderEpisodes((episode) => {
            const board = episode.id && linked.get(episode.id);
            if (board) return { tile: tile(board) };
            return {
              create: scene.writable && (
                <Button
                  size="sm"
                  disabled={locked}
                  variant="secondary"
                  aria-label={"为" + episodeTitle(episode) + "新建故事板"}
                  onClick={() => openForm(undefined, episode)}
                >
                  新建故事板
                </Button>
              ),
            };
          }, create)}
          {!props.detail && !!independent.length && (
            <section className="grid min-w-0 gap-4" aria-label="分镜故事板列表">
              {version && (
                <Typeset as="h3" variant="label">
                  其他故事板
                </Typeset>
              )}
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,23rem),1fr))] gap-4">
                {independent.map((board) => (
                  <EpisodeTile key={board.id} {...tile(board)}>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={locked}
                      onClick={() => onBoard(board)}
                    >
                      编辑
                    </Button>
                  </EpisodeTile>
                ))}
              </div>
            </section>
          )}
          {!boards.length && !version && (
            <ContentState
              title="从第一集开始"
              description="新建故事板，或从剧本确认分集后继续。"
            />
          )}
        </div>
      )}
      <Dialog
        open={!!form}
        onOpenChange={(open) => {
          if (!open) setForm(undefined);
        }}
      >
        {form && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {form.board ? "编辑分集名" : "新建故事板"}
              </DialogTitle>
              <DialogDescription>
                故事板和片段会同步到当前画布。
              </DialogDescription>
            </DialogHeader>
            <form
              className="grid gap-5"
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor={id}>分集名</FieldLabel>
                  <Input
                    autoFocus
                    id={id}
                    value={form.name}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) =>
                      setForm({ ...form, name: event.target.value })
                    }
                    maxLength={100}
                  />
                </Field>
                {(episodes.length > 0 || form.episode) && (
                  <Field>
                    <FieldLabel htmlFor={id + "-episode"}>剧本分集</FieldLabel>
                    <OptionSelect
                      id={id + "-episode"}
                      label="剧本分集"
                      value={form.episode}
                      options={[
                        { value: "", label: "不关联" },
                        ...(form.episode === "previous"
                          ? [{ value: "previous", label: "保留原版本关联" }]
                          : []),
                        ...options.map((e) => ({
                          value: e.id,
                          label: episodeTitle(e),
                        })),
                      ]}
                      onValueChange={(value) =>
                        setForm({ ...form, episode: value })
                      }
                    />
                  </Field>
                )}
              </FieldGroup>
              {error && (
                <FeedbackToast message={error} onDismiss={() => setError("")} />
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setForm(undefined)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  disabled={locked || !scene.writable || !form.name.trim()}
                >
                  {form.board ? "保存" : "创建"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function BoardEditor({
  scene,
  projectID,
  board,
  clipID,
  grid,
  onGrid,
  onBoard,
  onTimeline,
  heading,
  toolbar,
}: Props & { board: ProductionBoard; heading: ReactNode }) {
  const { graph, client } = scene;
  const picker = useProductionMedia(scene, projectID, board.id);
  const sources = boardSources(graph, board.id);
  const preview = useTimelineMedia(
    projectID,
    scene.dto.id + "/" + board.id,
    JSON.stringify([...new Set(sources.flatMap((s) => s.assetID ?? []))]),
  );
  const mediaNodes = board.clips.map((clip, i) => {
    const pin = sources[i];
    const media = pin.assetID && preview.media[pin.assetID];
    return media &&
      media.asset.kind === "video" &&
      (!pin.version || String(media.asset.revision) === pin.version)
      ? { ...clip, metadata: { ...clip.metadata, content: media.url } }
      : clip;
  });
  return (
    <div className={styles.storyboardEditor}>
      {preview.error && (
        <Alert>
          <AlertDescription>
            {preview.error}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => preview.retry()}
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <DramaStoryboard
        projectID={projectID}
        graph={graph}
        client={client}
        mediaNodes={mediaNodes}
        boardID={board.id}
        selected
        reading={scene.reading}
        connectImage={scene.connectImage}
        renderInput={scene.renderInput}
        stage={{
          toolbar,
          heading,
          pickImage: picker.pick,
          initialClip: clipID,
          grid,
          onGrid,
          writable: scene.writable,
          onClip: (id) => onBoard(board, id),
          renderCut: (selection) => (
            <StoryboardCut
              scene={scene}
              board={board}
              selection={selection}
              onOpen={onTimeline}
            />
          ),
        }}
        pickVideo={picker.pick}
      />
      {picker.dialog}
    </div>
  );
}
