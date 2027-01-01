"use client";

import { Typeset } from "@/components/ui/typeset";
import { useMemo, useState, type ReactNode } from "react";
import {
  AudioLines,
  BookOpen,
  Box,
  Clapperboard,
  Cuboid,
  Ellipsis,
  FileText,
  Frame,
  MapPin,
  Pencil,
  Plus,
  UserRound,
  Video,
} from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { productionCover } from "./production-cover";
import { canvasOriginalFile } from "@/components/canvas/lib/canvas-original-download";
import { DramaThumbnail } from "@/components/canvas/drama-thumbnail";
import {
  addDramaNode,
  applyAssetDetails,
  assetDetails,
  type AssetDetails,
} from "@/components/canvas/drama-nodes";
import { DramaAssetDetailsDialog } from "@/components/canvas/drama-asset-details";
import {
  appearanceLabels,
  type ProductionBoard,
  type ProductionGroup,
  type productionAssets,
} from "@/components/canvas/drama-production";
import {
  saveDramaGraph,
  writableDramaGraph,
} from "@/components/canvas/drama-workspace";
import type { DramaStageContext } from "@/components/canvas/yjs-workspace";
import {
  ProjectMediaPreview,
  ProjectMediaThumbnail,
} from "@/components/media/project-media";
import { isEmptyCanvasMedia } from "@/components/canvas-editor/lib/canvas-media-source";
import { useProductionMedia } from "./production-media";
import styles from "./project-workspace.module.css";

type Kind = "character" | "location" | "prop";
type GroupView = ReturnType<typeof productionAssets>;
type Entry = {
  entry: API.Summary;
  image?: string;
  appearances?: string;
  role?: string;
  nodeID?: string;
};

export function DefinitionCard({
  label,
  kind,
  appearances,
  role,
  note,
  onOpen,
  image,
  projectID,
}: Omit<Entry, "entry" | "nodeID"> & {
  label: string;
  kind: Kind;
  note?: string;
  projectID: string;
  onOpen: () => void;
}) {
  const Icon = { character: UserRound, location: MapPin, prop: Box }[kind];
  const caption = [appearances, note].filter(Boolean).join(" · ");
  return (
    <Button
      variant="ghost"
      className={styles.assetCard}
      aria-label={label}
      aria-description={
        [role, caption].filter(Boolean).join(" · ") || undefined
      }
      onClick={onOpen}
    >
      <span className={styles.assetCover}>
        {image ? (
          <ProjectMediaThumbnail
            projectID={projectID}
            id={image}
            kind="image"
            fit="contain"
          />
        ) : (
          <span className="flex flex-col items-center gap-2 text-muted-foreground">
            <Icon aria-hidden className="size-5" />
            <Typeset as="span" variant="caption">
              待补充
            </Typeset>
          </span>
        )}
        {role && <Badge variant="secondary">{role}</Badge>}
      </span>
      <Typeset as="span" title={label}>
        {label}
      </Typeset>
      {caption && (
        <Typeset
          as="span"
          variant="caption"
          className="truncate"
          title={caption}
        >
          {caption}
        </Typeset>
      )}
    </Button>
  );
}
type Props = {
  projectID: string;
  scene: DramaStageContext;
  kind: string;
  groups: GroupView;
  expanded: boolean;
  catalog?: Record<Kind, Entry[]>;
  episodes: API.Episode[];
  boards: ProductionBoard[];
  script?: {
    count?: number;
    title: string;
    open: () => void;
    adopted: boolean;
  };
  media: API.AssetSummary[];
  nodes: API.NodeDTO[];
  writable: boolean;
  empty?: ReactNode;
  onCanvas: (id: string) => void;
  onTimeline: (id: string) => void;
  onBoard: (board: ProductionBoard) => void;
  onEntry: (entry: API.Summary, kind: Kind) => void;
};

function Cover({
  label,
  children,
  badge,
  action,
  menu,
}: {
  label: string;
  children: ReactNode;
  badge?: string;
  action?: () => void;
  menu?: ReactNode;
}) {
  return (
    <div className={styles.assetSlot}>
      <Button
        variant="ghost"
        className={styles.assetCard}
        aria-label={label}
        onClick={action}
      >
        <span className={styles.assetCover}>
          {children}
          {badge && <Badge variant="secondary">{badge}</Badge>}
        </span>
        <Typeset as="span" className="truncate" title={label}>
          {label}
        </Typeset>
      </Button>
      {menu && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon-sm"
              variant="secondary"
              aria-label={label + "更多操作"}
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>{menu}</DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

// Shared with the canvas details editor. Cancelling a new look never creates an orphan.
export function CreateDramaAsset({
  scene,
  episodes,
  kind,
  parent,
  onClose,
}: {
  scene: DramaStageContext;
  episodes: API.Episode[];
  kind: AssetDetails["kind"];
  parent?: ProductionGroup;
  onClose: () => void;
}) {
  const [epoch] = useState(() => scene.client.getDocumentEpoch());
  const initial: AssetDetails = {
    name: parent?.title ?? "",
    kind,
    ownerID: parent?.id,
    episodes: [],
    variant: parent ? "" : kind === "character" ? "基础形象" : "基础场景",
  };
  return (
    <DramaAssetDetailsDialog
      initial={initial}
      nodeID=""
      nodes={scene.graph.nodes}
      episodes={episodes.map((e, i) => ({
        id: e.id,
        number: e.seq_no ?? i + 1,
      }))}
      disabled={!scene.writable}
      onClose={onClose}
      onSave={(details) => {
        try {
          if (
            !scene.writable ||
            !epoch ||
            epoch !== scene.client.getDocumentEpoch()
          )
            throw new Error("画布已切换，请重新打开");
          const state = writableDramaGraph(scene.client);
          const created = addDramaNode(
            state,
            kind === "character" ? "drama:character" : "drama:scene",
          );
          saveDramaGraph(
            scene.client,
            applyAssetDetails(created.graph, created.id, details),
          );
          onClose();
        } catch (reason) {
          toast.error(reason instanceof Error ? reason.message : "新建失败");
        }
      }}
    />
  );
}

export function ProductionLibrary({
  scene,
  kind,
  groups,
  catalog,
  expanded,
  episodes,
  boards,
  script,
  media,
  nodes,
  empty,
  projectID,
  writable,
  onCanvas,
  onTimeline,
  onBoard,
  onEntry,
}: Props) {
  const [detail, setDetail] = useState<string>();
  const [newVariant, setNewVariant] = useState(false);
  const [preview, setPreview] = useState<API.AssetSummary>();
  const picker = useProductionMedia(
    { ...scene, writable: writable && scene.writable },
    projectID,
  );
  const all = kind === "all";
  const canEdit = writable && scene.writable;
  const current = [...groups.character, ...groups.location].find(
    (group) => group.id === detail,
  );
  const variant = current?.kind === "character" ? "形象" : "视角";
  const byID = useMemo(
    () => new Map(scene.graph.nodes.map((n) => [n.id, n])),
    [scene.graph.nodes],
  );
  const sections: ReactNode[] = [];
  function section(key: string, title: string, cards: ReactNode[]) {
    if (!cards.length || (!all && kind !== key)) return;
    sections.push(
      <section
        className="grid min-w-0 gap-3"
        aria-label={title}
        key={key}
        data-shape={
          ["board", "director", "timeline", "video"].includes(key)
            ? "wide"
            : "square"
        }
      >
        {all && (
          <Typeset as="h3" variant="label">
            {title}
          </Typeset>
        )}
        <div className={styles.assetCards}>{cards}</div>
      </section>,
    );
  }
  for (const [key, title, Icon] of [
    ["character", "角色", UserRound],
    ["location", "场景", MapPin],
    ["prop", "道具", Box],
  ] as const) {
    const bundles = key === "prop" ? [] : groups[key];
    const cards = bundles.flatMap((group) => {
      const views = expanded
        ? group.items
        : [
            group.items.find((item) => !isEmptyCanvasMedia(item)) ??
              group.items[0],
          ];
      return views.map((node) => {
        const info = assetDetails(node);
        const label = expanded
          ? group.title + " · " + info.variant
          : group.title;
        const open = () => setDetail(group.id);
        return (
          <Cover
            key={node.id}
            label={label}
            action={open}
            badge={
              expanded
                ? undefined
                : "共 " +
                  group.items.length +
                  (key === "character" ? " 个形象" : " 个视角")
            }
            menu={
              <>
                <DropdownMenuItem onSelect={open}>
                  <Pencil />
                  在当前编辑
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onCanvas(node.id)}>
                  <Frame />
                  去画布中编辑
                </DropdownMenuItem>
              </>
            }
          >
            <DramaThumbnail
              projectID={projectID}
              node={node}
              fallback={<Icon />}
            />
          </Cover>
        );
      });
    });
    if (key === "prop") {
      for (const node of groups.prop) {
        cards.push(
          <Cover
            key={node.id}
            label={node.title}
            action={() => onCanvas(node.id)}
          >
            <DramaThumbnail
              node={node}
              projectID={projectID}
              fallback={<Box />}
            />
          </Cover>,
        );
      }
    }
    for (const { entry, image, appearances, role, nodeID } of catalog?.[key] ??
      []) {
      const name = entry.name || title;
      cards.push(
        <div className={styles.assetSlot} key={"definition-" + entry.head?.id}>
          <DefinitionCard
            projectID={projectID}
            label={name}
            kind={key}
            image={image}
            role={role}
            appearances={appearances}
            onOpen={() => onEntry(entry, key)}
          />
          {nodeID && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={name + "更多操作"}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onEntry(entry, key)}>
                  <Pencil />
                  查看设定
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onCanvas(nodeID)}>
                  <Frame />
                  去画布中编辑
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>,
      );
    }
    section(key, title, cards);
  }
  for (const [key, label, Icon] of [
    ["director", "3D 导演台", Cuboid],
    ["text", "文本", FileText],
    ["timeline", "多轨剪辑器", Clapperboard],
  ] as const) {
    section(
      key,
      label,
      nodes.flatMap((n) => {
        const id = n.id;
        if (!id || n.node_type !== key) return [];
        const name = n.title || label;
        const cover = productionCover(n);
        const source = cover?.nodeID ? byID.get(cover.nodeID) : undefined;
        const open = () => (key === "timeline" ? onTimeline(id) : onCanvas(id));
        const card = (
          <Button
            variant="ghost"
            className={styles.assetCard}
            aria-label={name}
            onClick={key === "director" ? undefined : open}
          >
            <span className={styles.assetCover}>
              {key === "text" && n.config?.text ? (
                <span className="line-clamp-4 px-4 text-left">
                  {n.config.text.slice(0, 100)}
                </span>
              ) : source &&
                source.type === cover?.kind &&
                (!cover.id ||
                  canvasOriginalFile(source)?.fileId === cover.id) ? (
                <DramaThumbnail
                  node={source}
                  projectID={projectID}
                  fallback={<Icon />}
                />
              ) : cover?.id ? (
                <ProjectMediaThumbnail
                  projectID={projectID}
                  id={cover.id}
                  kind={cover.kind}
                />
              ) : (
                <Icon />
              )}
              {cover && <Badge variant="secondary">{cover.label}</Badge>}
            </span>
            <Typeset as="span" className="truncate">
              {name}
            </Typeset>
          </Button>
        );
        return [
          <div className={styles.assetSlot} key={id}>
            {key === "director" ? scene.director(id, card) : card}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon-sm"
                  aria-label={name + "操作"}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => onCanvas(id)}>
                    <Frame />
                    去画布中编辑
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>,
        ];
      }),
    );
  }
  for (const [key, title] of [
    ["image", "图片"],
    ["video", "视频"],
    ["audio", "音频"],
  ] as const) {
    section(
      key,
      title,
      media.flatMap((asset) =>
        asset.kind === key && asset.id
          ? [
              <Cover
                key={asset.id}
                label={asset.file_name || title}
                action={() => setPreview(asset)}
              >
                {key === "audio" ? (
                  <AudioLines />
                ) : (
                  <ProjectMediaThumbnail
                    projectID={projectID}
                    id={asset.id}
                    kind={key}
                  />
                )}
              </Cover>,
            ]
          : [],
      ),
    );
  }
  if (script)
    section("script", "剧本", [
      <Cover
        key="script"
        label={script.title}
        action={script.open}
        badge={
          (script.adopted ? "已采用" : "剧本草稿") +
          (script.count ? " · " + script.count + " 集" : "")
        }
      >
        <BookOpen />
      </Cover>,
    ]);
  section(
    "board",
    "分镜故事板",
    boards.map((board) => (
      <Cover
        key={board.id}
        label={board.title}
        action={() => onBoard(board)}
        badge={board.ready + "/" + board.clips.length + " 个视频"}
        menu={
          <>
            <DropdownMenuItem onSelect={() => onBoard(board)}>
              编辑分镜
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onCanvas(board.id)}>
              去画布中编辑
            </DropdownMenuItem>
          </>
        }
      >
        {board.cover ? (
          <DramaThumbnail
            node={board.cover}
            projectID={projectID}
            fallback={<Video />}
          />
        ) : (
          <Video />
        )}
      </Cover>
    )),
  );
  return (
    <>
      <div className="grid min-w-0 gap-7">
        {sections}
        {!sections.length && empty}
      </div>
      <Dialog
        open={!!current}
        onOpenChange={(open) => {
          if (!open) {
            setDetail(undefined);
            setNewVariant(false);
            picker.close();
          }
        }}
      >
        {current && (
          <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="truncate pr-8">
                {current.title}
              </DialogTitle>
              <DialogDescription>
                {current.items.length} 个{variant}
              </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] gap-3">
              {current.items.map((item) => {
                const info = assetDetails(item);
                return (
                  <div key={item.id} className="grid min-w-0 gap-1.5">
                    <Button
                      variant="secondary"
                      className="relative aspect-[4/3] h-auto overflow-hidden p-0"
                      aria-label={info.variant + "去画布中编辑"}
                      onClick={() => onCanvas(item.id)}
                    >
                      <DramaThumbnail
                        projectID={projectID}
                        node={item}
                        fallback={
                          info.kind === "character" ? <UserRound /> : <MapPin />
                        }
                      />
                    </Button>
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <Typeset as="span" variant="body" className="truncate">
                        {info.variant}
                      </Typeset>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={info.variant + "更多操作"}
                          >
                            <Ellipsis />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              disabled={!canEdit}
                              onSelect={() => scene.editDetails(item.id)}
                            >
                              编辑
                            </DropdownMenuItem>
                            {isEmptyCanvasMedia(item) && (
                              <DropdownMenuItem
                                disabled={!canEdit}
                                onSelect={() => picker.pick(item.id)}
                              >
                                添加图片
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              onSelect={() => onCanvas(item.id)}
                            >
                              去画布中编辑
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {info.episodes.length > 0 && (
                      <Typeset as="span" variant="caption">
                        {appearanceLabels(info.episodes)}
                      </Typeset>
                    )}
                  </div>
                );
              })}
              {canEdit && (
                <Button
                  variant="outline"
                  className="aspect-[4/3] h-auto border-dashed"
                  onClick={() => setNewVariant(true)}
                >
                  <Plus data-icon="inline-start" />
                  新增{variant}
                </Button>
              )}
            </div>
            {newVariant && (
              <CreateDramaAsset
                scene={{ ...scene, writable: canEdit }}
                episodes={episodes}
                kind={current.kind}
                parent={current}
                onClose={() => setNewVariant(false)}
              />
            )}
            {picker.dialog}
          </DialogContent>
        )}
      </Dialog>
      {preview?.id && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreview(undefined);
          }}
        >
          <DialogContent className="sm:max-w-3xl" aria-describedby={undefined}>
            <DialogTitle className="truncate pr-8">
              {preview.file_name || "素材"}
            </DialogTitle>
            <div className="relative aspect-video max-h-[70dvh]">
              <ProjectMediaPreview
                projectID={projectID}
                id={preview.id}
                kind={preview.kind}
                large
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
