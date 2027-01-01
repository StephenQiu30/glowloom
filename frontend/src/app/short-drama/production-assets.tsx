"use client";

import { AssetDetail } from "./production-asset-detail";
import { Typeset } from "@/components/ui/typeset";
import { saveLibrarySceneCover } from "./library-scene-cover";
import { LibraryCreate } from "./library-create";
import { ProjectAssetDialog } from "@/components/media/project-asset-dialog";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { canvasAssetPayload } from "@/components/canvas/runtime/components/assets/picker/library-picker-content";
import { projectSubjectMedia } from "@/components/canvas-editor/subject/subject-node-state";
import type { LibraryCreation } from "@/components/canvas-editor/types/canvas-document-integration";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import styles from "./project-workspace.module.css";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";

import { ListPagination } from "@/components/layout/list-pagination";
import type { PageSize } from "@/lib/pagination";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ContentState } from "@/components/layout/content-state";
import {
  episodeAssets,
  episodeDefinitions,
  libraryAppearances,
  readDefinitions,
  saveEpisodeImage,
  type LibraryDefinition,
} from "./library-episode";
import { LibraryExport, saveOriginal } from "./library-export";
import {
  productionAssets,
  productionBoards,
  type ProductionBoard,
} from "@/components/canvas/drama-production";
import type { DramaStageContext } from "@/components/canvas/yjs-workspace";
import {
  CreateDramaAsset,
  DefinitionCard,
  ProductionLibrary,
} from "./production-library";
import { getAgentEpisodeProduction } from "@/api/agent";
import { OptionSelect } from "@/components/ui/option-select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";

import {
  Plus,
  Ellipsis,
  Trash2,
  GalleryVerticalEnd,
  AudioLines,
  FileText,
  Search,
  UserRound,
  MapPin,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import useSWR from "swr";
import {
  getBibleEntry,
  confirmBibleEntry,
  createBibleEntry,
  createLibraryRole,
  deleteLibraryRole,
  openLibraryAsset,
  deleteBibleEntry,
  listBibleEntries,
} from "@/api/bible";
import { uploadMediaAsset } from "@/api/media";
import { useProductionLibraryMedia } from "./use-production-library-media";
import { validateUpload } from "@/components/media/library";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { UploadDialog } from "@/components/media/upload-dialog";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";
import { impactProof } from "@/components/subjects/contracts";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Badge } from "@/components/ui/badge";
import {
  BatchTurnaround,
  CharacterTurnaround,
  type SheetIntent,
} from "./character-turnaround";
import { useScriptWrite } from "./use-script-write";
import { Button } from "@/components/ui/button";
import { PageBar } from "@/components/layout/page-toolbar";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

const kinds = [
  { id: "character", label: "角色" },
  { id: "location", label: "场景" },
  { id: "prop", label: "道具" },
] as const;
type Kind = (typeof kinds)[number]["id"];
type RemovalTarget = { kind: Kind; entry: API.Summary };

export function ProductionAssets({
  scene,
  onBoard,
  onTimeline,
  version,
  category,
  onCategory,
  assetTitle,
  scriptHead,
  onScript,
  canvasID,
  actorID,
  scopeID,
  episodes,
  onGenerate,
  onCanvas,
  active,
  projectID,
  owner,
  writable,
  onLock,
}: {
  scene: DramaStageContext;
  category: string;
  onCategory: (value: string) => void;
  onBoard: (board?: ProductionBoard) => void;
  assetTitle?: string;
  scriptHead?: API.ProjectState;
  onScript: () => void;
  onTimeline: (id: string) => void;
  version?: string;
  canvasID?: string;
  actorID: string;
  scopeID: string;
  episodes: API.Episode[];
  onGenerate: (text: string, sheet?: SheetIntent) => void;
  onCanvas: (
    id?: string,
    request?: LibraryCreation,
    targetCanvasID?: string,
  ) => void;
  active: boolean;

  projectID: string;
  owner: string;
  writable: boolean;
  onLock: (locked: boolean) => void;
}) {
  const tab = kinds.find((kind) => kind.id === category)?.id ?? "media";
  const filter = tab === "media" ? category : "all";
  const [inspect, setInspect] = useState<{
    entry: API.Summary;
    look?: string;
    kind: Kind;
  }>();
  const [sheet, setSheet] = useState<{ entry: API.Summary; look?: string }>();
  const [episode, setEpisode] = useState("all");
  const [layout, setLayout] = useState("grid");
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(1);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<"character" | "scene">();
  const [upload, setUpload] = useState<File>();
  const [roleUploading, setRoleUploading] = useState(false);
  const [roleUploadError, setRoleUploadError] = useState("");
  const [picking, setPicking] = useState(false);
  const inputID = useId();
  const kindForPicker = tab === "media" ? filter : "image";
  const canSelectMultiple =
    kindForPicker === "video" || kindForPicker === "audio";
  const extensions =
    kindForPicker === "audio"
      ? ["mp3", "wav", "m4a", "aac", "flac"]
      : kindForPicker === "video"
        ? ["mp4", "mov", "webm"]
        : ["jpg", "jpeg", "png", "webp"];
  const openFile = () => document.getElementById(inputID)?.click();
  async function saveRole(
    source: API.LibraryRoleInput,
    key: string,
    signal: AbortSignal,
  ) {
    const receipt = await createLibraryRole({ pid: projectID }, source, {
      signal,
      headers: { "Idempotency-Key": key },
    });
    if (!isProjectID(receipt.entry_id) || receipt.kind !== "character")
      throw new RequestError("invalid_receipt");
    return receipt.entry_id;
  }
  async function addRole(source: API.LibraryRoleInput) {
    const key = crypto.randomUUID();
    setPicking(false);
    await write.submit(async ({ signal }) => {
      const id = await saveRole(source, key, signal);
      if (signal.aborted) return;
      await entities.mutate();
      onCanvas(id);
    });
  }
  function uploadRole(file: File) {
    const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
    const invalid =
      validateUpload(file) ||
      (!extensions.includes(extension) ? "请选择 JPG、PNG 或 WebP 图片。" : "");
    setRoleUploadError(
      invalid || (!canvasID ? "画布还未就绪，请稍后重试。" : ""),
    );
    if (invalid || !canvasID || write.locked) return;
    const target = canvasID;
    const uploadKey = crypto.randomUUID();
    const roleKey = crypto.randomUUID();
    let imageID: string | undefined;

    void write.submit(async ({ signal }) => {
      setRoleUploading(true);
      try {
        if (!imageID) {
          const { asset } = await uploadMediaAsset(
            { pid: projectID },
            { local_review_confirmed: true },
            file,
            { signal, headers: { "Idempotency-Key": uploadKey } },
          );
          if (
            !isProjectID(asset?.id) ||
            asset.project_id !== projectID ||
            asset.kind !== "image"
          )
            throw new RequestError("invalid_receipt");
          imageID = asset.id;
        }
        signal.throwIfAborted();
        await saveRole(
          { source: "upload", canvas_id: target, image_id: imageID },
          roleKey,
          signal,
        );
        if (!signal.aborted) {
          await Promise.all([entities.mutate(), media.mutate()]);
        }
      } finally {
        if (!signal.aborted) setRoleUploading(false);
      }
    });
  }
  function openAssetCanvas(kind: Kind, entry: API.Summary) {
    const id = entry.head?.id;
    if (
      id &&
      canvas.nodes?.some(
        (node) => node.id === id && node.node_type === "subject",
      )
    ) {
      onCanvas(id);
      return;
    }
    const revision = entry.head?.revision;
    if (!writable || !id || revision == null || !canvasID || write.locked)
      return;
    const key = crypto.randomUUID();
    void write.submit(async ({ signal }) => {
      const receipt = await openLibraryAsset(
        { pid: projectID, kind, id },
        { canvas_id: canvasID, expected_revision: revision },
        { signal, headers: { "Idempotency-Key": key } },
      );
      const [target] = receipt.canvas_ids ?? [];
      if (
        receipt.entry_id !== id ||
        receipt.kind !== kind ||
        receipt.revision !== revision ||
        receipt.version_id !== entry.head?.current_version_id ||
        !isProjectID(target)
      )
        throw new RequestError("invalid_receipt");
      if (!signal.aborted) onCanvas(id, undefined, target);
    });
  }
  async function addScene(request: LibraryCreation, openCanvas = true) {
    if (tab !== "location") return;
    if (tab === "location" && !openCanvas && request.primary && !canvasID)
      throw new Error("项目画布尚未就绪，请稍后重试");
    const prefix = "未命名场景 ";
    const names = new Set(entities.data?.entries.map((e) => e.name));
    let index = 1;
    while (names.has(prefix + index)) index++;
    const title = prefix + index;
    const key = crypto.randomUUID();
    setPicking(false);
    setUpload(undefined);
    await write.submit(async ({ signal }) => {
      const receipt = await createBibleEntry(
        { pid: projectID, kind: tab },
        { expected_revision: 0, [tab]: { name: title } },
        { signal, headers: { "Idempotency-Key": key } },
      );
      if (!isProjectID(receipt.entry_id) || receipt.kind !== tab)
        throw new RequestError("invalid_receipt");
      if (tab === "location" && !openCanvas && request.primary && canvasID) {
        await saveLibrarySceneCover(
          { actorID, scopeID, projectID, canvasID },
          { id: receipt.entry_id, title, image: request.primary },
          signal,
        );
      }
      if (signal.aborted) return;
      await entities.mutate();
      if (openCanvas)
        onCanvas(undefined, { ...request, title, entryID: receipt.entry_id });
    });
  }
  async function insert(asset?: API.AssetSummary, url?: string) {
    if (
      asset &&
      (!asset.id ||
        asset.project_id !== projectID ||
        asset.kind !== kindForPicker)
    )
      throw new Error("素材与当前分类不符");
    if (tab === "character") {
      if (!canvasID) throw new Error("项目画布尚未就绪，请稍后重试");
      return addRole(
        asset?.id
          ? { source: "library", canvas_id: canvasID, image_id: asset.id }
          : { source: "canvas", canvas_id: canvasID },
      );
    }
    const request: LibraryCreation =
      tab === "media" ? { type: filter } : { type: "subject", title: "场景" };
    if (asset?.id) {
      if (tab !== "media")
        request.primary = projectSubjectMedia(asset, projectID);
      else {
        const source =
          url ??
          (
            await readProjectMediaPreview(
              projectID,
              asset.id,
              new AbortController().signal,
              { expected: { kind: asset.kind!, revision: asset.revision } },
            )
          ).url;
        request.media = canvasAssetPayload(asset, source);
      }
    }
    if (tab !== "media") return addScene(request);
    setPicking(false);
    setUpload(undefined);
    onCanvas(undefined, request);
  }
  const [preview, setPreview] = useState<string>();
  const [removing, setRemoving] = useState<RemovalTarget>();
  const assetButtonID = useId();
  const write = useScriptWrite();
  useEffect(() => {
    onLock(write.locked);
    return () => onLock(false);
  }, [onLock, write.locked]);
  const media = useProductionLibraryMedia(
    owner,
    projectID,
    active,
    scene.dto.nodes,
  );
  function useEntries(kind: Kind) {
    return useSWR(
      active ? [owner, projectID, "production-assets", kind] : null,
      async () => {
        const entries: API.Summary[] = [];
        let cursor: string | undefined;
        do {
          const result = await listBibleEntries({
            pid: projectID,
            kind,
            limit: 200,
            cursor,
          });
          entries.push(...(result.entries ?? []));
          cursor = result.next_cursor;
        } while (cursor);
        return { entries };
      },
    );
  }
  const groups = {
    character: useEntries("character"),
    location: useEntries("location"),
    prop: useEntries("prop"),
  };
  const entities = groups[tab === "media" ? "character" : tab];
  const formats = [
    ["director", "3D 导演台"],
    ["text", "文本"],
    ["image", "图片"],
    ["video", "视频"],
    ["audio", "音频"],
    ["script", "剧本"],
    ["board", "分镜故事板"],
    ["timeline", "多轨剪辑器"],
  ];
  const canvas = scene.dto;
  const nodeTab = [
    "director",
    "text",
    "timeline",
    "board",
    "script",
    "all",
  ].includes(filter);
  const inventory = productionAssets(scene.graph);
  const manual = episode.startsWith("manual-");
  const all = tab === "media" && filter === "all";
  const boards = productionBoards(scene.graph);
  const head = scriptHead?.draft_version_id ?? scriptHead?.adopted_version_id;
  const scriptTitle = assetTitle ?? "项目剧本";
  const queryText = query.trim().toLocaleLowerCase();
  const matches = (text?: string) =>
    !queryText || !!text?.toLocaleLowerCase().includes(queryText);
  const filteredGroups = productionAssets(scene.graph, { query, episode });
  const filteredBoards = boards.filter(
    (board) =>
      matches(board.title) &&
      (episode === "all" ||
        (board.episode?.id === episode && board.episode.version === version)),
  );
  const linkedClips = new Set(
    boards
      .filter((b) => b.episode?.id === episode && b.episode.version === version)
      .flatMap((b) => b.clips.map((c) => c.id)),
  );
  const linkedAssets = new Set(
    (canvas.nodes ?? []).flatMap((node) =>
      node.id && linkedClips.has(node.id) && node.media_ref?.asset_id
        ? [node.media_ref.asset_id]
        : [],
    ),
  );
  const selected = episodes.find((e) => e.id === episode);
  const plan = useSWR(
    active && (tab !== "media" || all) && selected?.id
      ? [owner, projectID, selected.id, "library-episode"]
      : null,
    () => getAgentEpisodeProduction({ pid: projectID, eid: selected!.id! }),
  );
  const ids = episodes.flatMap((e) => (e.id ? [e.id] : []));
  const allPlans = useSWR(
    active && ids.length
      ? [owner, projectID, "library-definitions", ids]
      : null,
    () => readDefinitions(projectID, ids),
  );
  function adoptImage(target: LibraryDefinition, asset: API.AssetSummary) {
    if (
      !writable ||
      write.locked ||
      !inspect?.entry.head ||
      inspect.entry.head.id !== target.entry_id ||
      inspect.entry.head.current_version_id !== target.version_id ||
      inspect.entry.head.confirmed_version_id !== target.version_id ||
      inspect.kind !== target.kind ||
      !ids.includes(target.episodeID)
    )
      return;
    void write.submit(async ({ signal }) => {
      const saved = await saveEpisodeImage(projectID, target, asset, signal);
      if (signal.aborted) return;
      const updated = episodeDefinitions(saved, target.episodeID);
      await allPlans.mutate(
        (items) =>
          items && [
            ...items.filter((d) => d.episodeID !== target.episodeID),
            ...updated,
          ],
        false,
      );
      if (selected?.id === target.episodeID) await plan.mutate(saved, false);
    });
  }
  const scope = useSWR(
    active &&
      tab === "media" &&
      selected?.id &&
      filter !== "board" &&
      filter !== "script"
      ? [owner, projectID, canvasID, canvas.revision, episode, "library-links"]
      : null,
    () =>
      episodeAssets(projectID, episode, canvas.nodes ?? [], selected?.title),
  );
  const nodes = (canvas.nodes ?? []).filter(
    (n) =>
      (all || n.node_type === filter) &&
      !manual &&
      episode === (selected?.id ?? "all") &&
      (!selected ||
        scope.data?.linked.has(n.id ?? "") ||
        n.config?.timeline?.clips?.some((c) =>
          linkedClips.has(c.node_id ?? ""),
        )) &&
      [n.title, n.config?.text]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const definitions = selected
    ? (plan.data?.definitions ?? [])
    : (allPlans.data ?? []);
  const appearances = libraryAppearances(
    episodes,
    allPlans.error ? undefined : allPlans.data,
  );
  const imageIDs = (kind: string) =>
    new Set(
      (allPlans.data ?? []).flatMap((d) =>
        d.kind === kind && d.image_id ? [d.image_id] : [],
      ),
    );
  const labelName =
    kinds.find((k) => k.id === tab)?.label ??
    (filter === "all"
      ? "资产库"
      : formats.find(([key]) => key === filter)?.[1]);
  const chars = groups.character.data?.entries ?? [];
  const details = useSWR(
    active && chars.length
      ? [
          owner,
          projectID,
          "library-looks",
          chars.map((c) => [
            c.head?.id,
            c.head?.current_version_id,
            c.head?.revision,
          ]),
        ]
      : null,
    async () => {
      const result = new Map<string, API.CharacterContent>();
      for (let i = 0; i < chars.length; i += 6) {
        await Promise.all(
          chars.slice(i, i + 6).map(async (c) => {
            const id = c.head?.id;
            if (!id) return;
            const detail = await getBibleEntry({
              pid: projectID,
              id,
              kind: "character",
            });
            if (
              detail.head?.id === id &&
              detail.head.project_id === projectID &&
              detail.current?.id === c.head?.current_version_id &&
              detail.head.revision === c.head?.revision &&
              detail.current?.character
            )
              result.set(id, detail.current.character);
          }),
        );
      }
      return result;
    },
  );
  const characterImages = imageIDs("character");
  for (const c of details.data?.values() ?? [])
    for (const look of c.looks ?? [])
      for (const ref of look.references ?? [])
        if (ref.media?.asset_id) characterImages.add(ref.media.asset_id);
  const grouped = (entities.data?.entries ?? [])
    .filter((e) => e.name?.toLowerCase().includes(query.trim().toLowerCase()))
    .map((entry) => {
      const key = entry.head?.id;
      const character = details.data?.get(key ?? "");
      const looks = character?.looks ?? [];
      const related = definitions.filter((d) => d.entry_id === key);
      const definition = related.find((d) => d.image_id) ?? related[0];
      const image =
        definition?.image_id ??
        canvas.nodes?.find((n) => n.id === key && n.node_type === "subject")
          ?.config?.subject?.local?.primary?.asset_id ??
        looks.flatMap((l) => l.references ?? []).find((r) => r.media?.asset_id)
          ?.media?.asset_id;
      const count = looks.length
        ? looks.filter((l) => !l.references?.some((r) => r.media?.asset_id))
            .length
        : image
          ? 0
          : 1;
      return {
        entry,
        looks,
        related,
        current: !!character,
        display: entry.name,
        cardID: key,
        lookID: undefined as string | undefined,
        image,
        count,
        role: character?.definition?.role,
        appears:
          !!definition ||
          looks.some((l) =>
            l.applies_to?.some((scope) => scope.episode_id === episode),
          ),
      };
    })
    .filter((c) => episode === "all" || (!!selected && c.appears));
  const incomplete = grouped.filter((c) => c.count > 0);
  const grid = styles.assetCards;
  const cards = grouped.flatMap((c) => {
    if (layout !== "expanded") return [c];
    if (tab === "character" && c.looks.length)
      return c.looks
        .filter(
          (l) =>
            !selected ||
            !l.applies_to?.length ||
            l.applies_to.some((a) => a.episode_id === episode),
        )
        .map((look, i) => {
          const image = look.references?.find((r) => r.media?.asset_id)?.media
            ?.asset_id;
          return {
            ...c,
            image,
            display: [c.entry.name, look.name].filter(Boolean).join(" · "),
            count: image ? 0 : 1,
            lookID: look.id,
            cardID: c.cardID + "-" + (look.id ?? i),
          };
        });
    if (tab === "location") {
      const images = [
        ...new Set(c.related.flatMap((d) => (d.image_id ? [d.image_id] : []))),
      ];
      if (images.length > 1)
        return images.map((image, i) => ({
          ...c,
          image,
          display: c.entry.name + " · " + (i + 1),
          cardID: c.cardID + "-" + image,
        }));
    }
    return [c];
  });
  const allowCreate =
    writable && !write.locked && !query.trim() && episode === "all";
  const matching = (media.data ?? []).filter(
    (item) =>
      (all || item.kind === filter) &&
      !manual &&
      episode === (selected?.id ?? "all") &&
      (!selected ||
        linkedAssets.has(item.id ?? "") ||
        scope.data?.assets.has(item.id ?? "") ||
        (scope.data?.timelineTitle &&
          item.file_name === scope.data.timelineTitle + ".mp4")) &&
      (item.file_name ?? "").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const visible = matching.slice((page - 1) * pageSize, page * pageSize);
  function catalogEntries(kind: Kind) {
    return (groups[kind].data?.entries ?? []).flatMap((entry) => {
      if (!matches(entry.name) || !entry.head?.id || manual) return [];
      const id = entry.head.id;
      const d = definitions.filter((item) => item.entry_id === id);
      const looks =
        kind === "character" ? (details.data?.get(id)?.looks ?? []) : [];
      if (
        episode !== "all" &&
        (!selected ||
          !(
            d.length ||
            looks.some((l) =>
              l.applies_to?.some((e) => e.episode_id === episode),
            )
          ))
      )
        return [];
      const image =
        d.find((x) => x.image_id)?.image_id ??
        canvas.nodes?.find((n) => n.id === id && n.node_type === "subject")
          ?.config?.subject?.local?.primary?.asset_id ??
        looks.flatMap((l) => l.references ?? []).find((r) => r.media?.asset_id)
          ?.media?.asset_id;
      return [{ entry, image, appearances: appearances(kind, entry) }];
    });
  }
  const matchingScript =
    head &&
    (episode === "all" || (selected && head === version)) &&
    (matches(scriptTitle) || matches("剧本"));
  const filtered = !!queryText || episode !== "all";
  const resetFilters = () => {
    setEpisode("all");
    setSearching(false);
    setQuery("");
    setPage(1);
  };
  const emptyResults = (
    <ContentState
      title="暂无匹配的资产"
      actions={
        <Button variant="outline" onClick={resetFilters}>
          清除筛选
        </Button>
      }
    />
  );
  function emptyGallery() {
    if (tab !== "media" || !nodeTab || filter === "script" || scope.error)
      return;
    if (
      all &&
      (media.error || plan.error || Object.values(groups).some((g) => g.error))
    )
      return;
    if (
      scope.isLoading ||
      (all &&
        (media.isLoading ||
          plan.isLoading ||
          Object.values(groups).some((g) => g.isLoading)))
    )
      return <ContentState state="loading" title="正在读取资产" />;
    if (filtered) return emptyResults;
    if (filter === "board")
      return (
        <ContentState
          title="暂无分镜故事板"
          actions={
            <Button variant="outline" onClick={() => onBoard()}>
              前往分镜
            </Button>
          }
        />
      );
    if (!all)
      return allowCreate ? null : <ContentState title={`暂无${labelName}`} />;
    return (
      <ContentState
        title="还没有制作资产"
        actions={
          allowCreate && scene.writable ? (
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant="outline"
                onClick={() => setCreating("character")}
              >
                <UserRound data-icon="inline-start" /> 新建角色
              </Button>
              <Button variant="outline" onClick={() => setCreating("scene")}>
                <MapPin data-icon="inline-start" /> 新建场景
              </Button>
            </div>
          ) : undefined
        }
      />
    );
  }
  const gallery = (
    <ProductionLibrary
      scene={scene}
      kind={tab === "media" ? filter : tab}
      projectID={projectID}
      groups={filteredGroups}
      expanded={layout === "expanded"}
      catalog={
        all
          ? {
              character: catalogEntries("character"),
              location: catalogEntries("location"),
              prop: catalogEntries("prop"),
            }
          : undefined
      }
      episodes={episodes}
      media={all ? matching : []}
      boards={filteredBoards}
      script={
        matchingScript
          ? {
              title: scriptTitle,
              count: head === version ? episodes.length : 0,
              open: onScript,
              adopted: head === scriptHead?.adopted_version_id,
            }
          : undefined
      }
      nodes={nodes}
      writable={writable && !write.locked}
      empty={emptyGallery()}
      onBoard={onBoard}
      onCanvas={onCanvas}
      onTimeline={onTimeline}
      onEntry={(entry, kind) => setInspect({ entry, kind })}
    />
  );
  function removeEntry({ kind, entry }: RemovalTarget) {
    const head = entry.head;
    if (!head?.id || head.revision == null || write.locked) return;
    const params = { pid: projectID, kind, id: head.id };
    const revision = head.revision;
    let key = crypto.randomUUID();
    let body: API.ControlRequest = { expected_revision: revision };
    void write.submit(async ({ signal }) => {
      const send = () =>
        deleteBibleEntry(params, body, {
          signal,
          headers: { "Idempotency-Key": key },
        });
      const receipt =
        params.kind === "character"
          ? await deleteLibraryRole({ pid: projectID, id: params.id }, body, {
              signal,
              headers: { "Idempotency-Key": key },
            })
          : await send().catch((error: unknown) => {
              const proof =
                error instanceof RequestError &&
                error.code === "impact_acknowledgment_required"
                  ? impactProof(error.meta)
                  : undefined;
              if (!proof || body.acknowledged_impact) throw error;
              signal.throwIfAborted();
              // Keep the confirmed request stable when recovering an uncertain response.
              body = { ...body, acknowledged_impact: proof };
              key = crypto.randomUUID();
              return send();
            });
      if (receipt.entry_id !== params.id || receipt.revision !== revision + 1)
        throw new RequestError("invalid_receipt");
      if (signal.aborted) return;
      setRemoving(undefined);
      await entities.mutate();
    });
  }

  const writeFeedback = write.error && (
    <FeedbackToast
      message={write.error}
      action={
        write.unknown
          ? {
              label: "重试原操作",
              onClick: () => {
                if (!write.pending) void write.submit();
              },
            }
          : undefined
      }
    />
  );

  return (
    <section
      className={styles.surface}
      data-shape={
        tab === "location" ||
        (tab === "media" && ["director", "video", "timeline"].includes(filter))
          ? "wide"
          : "square"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <header className={styles.documentHeading}>
          <Typeset as="h2" className="text-2xl font-semibold">
            资产
          </Typeset>
          <Typeset variant="caption" className="mt-2">
            查看剧本和画布中的角色、场景与素材
          </Typeset>
        </header>
        <Button disabled={write.locked} onClick={() => onBoard()}>
          查看分镜列表
        </Button>
      </div>
      {creating && (
        <CreateDramaAsset
          kind={creating}
          scene={{
            ...scene,
            writable: scene.writable && writable && !write.locked,
          }}
          episodes={episodes}
          onClose={() => setCreating(undefined)}
        />
      )}
      <Tabs
        value={tab === "media" ? filter : tab}
        onValueChange={(value) => {
          if (write.locked) return;
          setPage(1);
          setQuery("");
          setSearching(false);
          if (manual && !["character", "location", "all"].includes(value))
            setEpisode("all");
          setLayout("grid");
          setPreview(undefined);
          onCategory(value);
        }}
      >
        <PageBar
          inline
          label="资产操作"
          filters={
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <OverflowNavigation label="制作资产分类">
                <TabsList variant="line" aria-label="资产库类型">
                  <TabsTrigger value="all" disabled={write.locked}>
                    全部
                  </TabsTrigger>
                  {kinds.map(({ id, label }) => (
                    <TabsTrigger key={id} value={id} disabled={write.locked}>
                      {label}{" "}
                      {(groups[id].data?.entries?.length ?? 0) +
                        (id === "prop" ? 0 : inventory[id].length)}
                    </TabsTrigger>
                  ))}
                  {formats.map(([key, title]) => (
                    <TabsTrigger key={key} value={key} disabled={write.locked}>
                      {title}{" "}
                      {key === "script"
                        ? scriptHead
                          ? Number(!!head)
                          : "…"
                        : key === "board"
                          ? boards.length
                          : ((["director", "text", "timeline"].includes(key)
                              ? canvas.nodes?.filter((n) => n.node_type === key)
                                  .length
                              : media.data?.filter((m) => m.kind === key)
                                  .length) ?? "…")}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </OverflowNavigation>
            </div>
          }
        >
          <LibraryExport
            pid={projectID}
            files={media.data ?? []}
            texts={(canvas.nodes ?? []).filter((n) => n.node_type === "text")}
            characters={characterImages}
            locations={imageIDs("location")}
          />
          {searching && (
            <InputGroup className="w-40 shrink-0">
              <InputGroupInput
                autoFocus
                type="search"
                placeholder={`搜索${labelName}`}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setSearching(false);
                    setQuery("");
                    setPage(1);
                  }
                }}
                aria-label={`搜索${labelName}名称`}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
              />
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
            </InputGroup>
          )}
          <Button
            size="icon"
            variant="outline"
            className="border border-border"
            aria-label={`搜索${labelName}`}
            onClick={() => {
              setSearching(!searching);
              setQuery("");
              setPage(1);
            }}
          >
            <Search />
          </Button>
          <div className="flex items-center rounded-lg border">
            <OptionSelect
              label="出现集数"
              className="h-8 max-w-32 border-0 bg-transparent shadow-none dark:bg-transparent"
              value={episode}
              onValueChange={(v) => {
                setEpisode(v);
                setPage(1);
              }}
              options={[
                { value: "all", label: "全集" },
                ...(all || tab === "character" || tab === "location"
                  ? inventory.manual.map((num) => ({
                      value: "manual-" + num,
                      label: "第 " + num + " 集（手动）",
                    }))
                  : []),
                ...episodes.flatMap((e, i) =>
                  e.id
                    ? [{ value: e.id, label: e.title || `第${i + 1}集` }]
                    : [],
                ),
              ]}
            />
            {(tab === "character" || tab === "location") && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={labelName + "展示方式"}
                  >
                    <GalleryVerticalEnd />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={layout}
                    onValueChange={setLayout}
                  >
                    <DropdownMenuRadioItem value="grid">
                      按{labelName}分组
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="expanded">
                      展开全部{tab === "character" ? "形象" : "子场景"}
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {writable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  disabled={write.locked || !scene.writable}
                >
                  <Plus data-icon="inline-start" />
                  添加资产
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => setCreating("character")}>
                    新建角色
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setCreating("scene")}>
                    新建场景
                  </DropdownMenuItem>
                  {(
                    [
                      "director",
                      "text",
                      "image",
                      "video",
                      "audio",
                      "timeline",
                    ] as const
                  ).map((type) => (
                    <DropdownMenuItem
                      key={type}
                      onSelect={() => onCanvas(undefined, { type })}
                    >
                      新建{formats.find((f) => f[0] === type)?.[1]}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </PageBar>
        <TabsContent value={filter}>
          {scope.error && (
            <Alert>
              <AlertDescription>
                分集素材读取失败
                <Button size="sm" onClick={() => void scope.mutate()}>
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {nodeTab ? (
            <>
              {all &&
                (media.error ||
                  Object.values(groups).some((g) => g.error) ||
                  plan.error) && (
                  <Alert>
                    <AlertDescription>
                      部分项目资产暂时无法读取
                      <Button
                        size="sm"
                        onClick={() => {
                          void media.mutate();
                          void plan.mutate();
                          for (const g of Object.values(groups))
                            void g.mutate();
                        }}
                      >
                        重试
                      </Button>
                    </AlertDescription>
                  </Alert>
                )}
              {gallery}
              {filter === "script" && !head && scriptHead && (
                <ContentState
                  title="暂无剧本"
                  actions={<Button onClick={onScript}>打开剧本</Button>}
                />
              )}
              {filter === "script" && !scriptHead && (
                <ContentState
                  title="查看项目剧本"
                  actions={<Button onClick={onScript}>打开剧本</Button>}
                />
              )}
              {filter === "script" && head && !matchingScript && emptyResults}
              {allowCreate &&
                !all &&
                filter !== "board" &&
                filter !== "script" && (
                  <div className={grid}>
                    <LibraryCreate
                      label={labelName!}
                      create={() => void insert()}
                    />
                  </div>
                )}
            </>
          ) : scope.isLoading ? (
            <ContentState state="loading" title="正在读取分集素材" />
          ) : (
            <>
              {media.error && (
                <Alert role="alert">
                  <AlertDescription>
                    无法读取项目素材。{" "}
                    <Button onClick={() => void media.mutate()}>重试</Button>
                  </AlertDescription>
                </Alert>
              )}
              {media.isLoading && (
                <ContentState
                  state="loading"
                  title="正在读取项目素材"
                  loadingLayout="grid"
                />
              )}
              {media.data &&
                !media.error &&
                !matching.length &&
                !allowCreate &&
                (filtered ? emptyResults : <ContentState title="暂无素材" />)}
              <div className={styles.mediaGrid}>
                {visible.map((asset) => {
                  const id = asset.id;
                  if (!isProjectID(id) || asset.project_id !== projectID)
                    return null;
                  const kind = asset.kind;
                  const label =
                    kind === "video"
                      ? "视频"
                      : kind === "image"
                        ? "图片"
                        : kind === "audio"
                          ? "音频"
                          : "文件";
                  const name =
                    asset.file_name?.trim() || `${label} · ${id.slice(0, 8)}`;
                  const playable = label !== "文件";
                  return (
                    <div key={id} className={styles.assetSlot}>
                      <HoverCard openDelay={250} closeDelay={100}>
                        <HoverCardTrigger asChild>
                          <Button
                            variant="ghost"
                            type="button"
                            className={styles.mediaTile}
                            id={assetButtonID + id}
                            aria-label={`预览 ${name}`}
                            disabled={!playable}
                            onClick={() => setPreview(id)}
                          >
                            <span className={styles.mediaCover}>
                              {kind === "audio" ? (
                                <AudioLines aria-hidden />
                              ) : active && tab === "media" && playable ? (
                                <ProjectMediaPreview
                                  projectID={projectID}
                                  id={id}
                                  kind={kind}
                                  revision={asset.revision}
                                  compact
                                  interactive={false}
                                />
                              ) : (
                                <FileText aria-hidden />
                              )}
                              {!!asset.duration_ms && (
                                <span className={styles.duration}>
                                  {String(
                                    Math.floor(asset.duration_ms / 60000),
                                  ).padStart(2, "0")}
                                  :
                                  {String(
                                    Math.floor(asset.duration_ms / 1000) % 60,
                                  ).padStart(2, "0")}
                                </span>
                              )}
                            </span>
                            <Typeset as="span" className="truncate px-3">
                              {name}
                            </Typeset>
                          </Button>
                        </HoverCardTrigger>
                        {active && playable && (
                          <HoverCardContent className="w-64 p-2" sideOffset={8}>
                            <div className="aspect-video overflow-hidden rounded-lg bg-muted">
                              <ProjectMediaPreview
                                projectID={projectID}
                                id={id}
                                kind={kind}
                                revision={asset.revision}
                                compact
                                interactive={false}
                              />
                            </div>
                            <Typeset variant="body" className="truncate">
                              {name}
                            </Typeset>
                          </HoverCardContent>
                        )}
                      </HoverCard>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon-sm"
                            variant="secondary"
                            aria-label={name + "操作"}
                          >
                            <Ellipsis />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setPreview(id)}>
                            预览
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => void saveOriginal(projectID, asset)}
                          >
                            下载
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      {preview === id && (
                        <Dialog
                          open
                          onOpenChange={(open) => {
                            if (!open) setPreview(undefined);
                          }}
                        >
                          <DialogContent
                            className="sm:max-w-3xl"
                            aria-describedby={undefined}
                            onCloseAutoFocus={(event) => {
                              event.preventDefault();
                              document
                                .getElementById(assetButtonID + id)
                                ?.focus();
                            }}
                          >
                            <DialogTitle className="truncate pr-8">
                              {name}
                            </DialogTitle>
                            <div className="relative aspect-video max-h-[70dvh]">
                              <ProjectMediaPreview
                                projectID={projectID}
                                id={id}
                                kind={kind}
                                large
                              />
                            </div>
                          </DialogContent>
                        </Dialog>
                      )}
                    </div>
                  );
                })}
                {allowCreate &&
                  media.data &&
                  page * pageSize >= matching.length && (
                    <LibraryCreate
                      label={labelName!}
                      create={() => void insert()}
                      upload={openFile}
                      pick={() => setPicking(true)}
                    />
                  )}
              </div>
              {matching.length > pageSize && (
                <ListPagination
                  mode="cursor"
                  label="项目素材分页"
                  current={page}
                  pageSize={pageSize}
                  hasNextPage={page * pageSize < matching.length}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => {
                    setPageSize(size);
                    setPage(1);
                  }}
                />
              )}
            </>
          )}
        </TabsContent>
        {kinds.map(({ id, label }) => (
          <TabsContent key={id} value={id}>
            {id !== "prop" && gallery}
            {entities.isLoading && (
              <ContentState
                state="loading"
                title={`正在读取${label}`}
                loadingLayout="list"
              />
            )}
            {entities.error && (
              <Alert role="alert">
                <AlertDescription>
                  无法读取{label}。{" "}
                  <Button onClick={() => void entities.mutate()}>重试</Button>
                </AlertDescription>
              </Alert>
            )}
            {(plan.error || (id === "character" && details.error)) && (
              <Alert>
                <AlertDescription>
                  读取资产设定失败
                  <Button
                    onClick={() => {
                      void plan.mutate();
                      void details.mutate();
                    }}
                  >
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {entities.data && (
              <>
                {(id === "location" || (id === "character" && details.data)) &&
                  incomplete.length > 0 &&
                  writable && (
                    <div className={styles.assetBanner}>
                      <Typeset as="h2" className="font-medium">
                        生成或导入{label}
                        {id === "character" ? "形象图" : "图"}
                      </Typeset>
                      <span>
                        有 <Typeset as="em">{incomplete.length}</Typeset>{" "}
                        {id === "character"
                          ? "个角色未有完整形象图"
                          : "个子场景尚无设定图"}
                        ，你可以手动上传或者 AI 批量生成
                      </span>
                      {id === "character" ? (
                        <BatchTurnaround
                          choices={incomplete}
                          key={[owner, projectID, episode, query].join("/")}
                          episodeID={selected?.id}
                          projectID={projectID}
                          generate={onGenerate}
                          disabled={write.locked}
                        />
                      ) : (
                        <Button
                          onClick={() =>
                            onGenerate(
                              "请为以下" +
                                label +
                                "生成缺少的设定图：" +
                                incomplete.map((c) => c.entry.name).join("、") +
                                "。",
                            )
                          }
                        >
                          批量生成
                        </Button>
                      )}
                    </div>
                  )}
                <div className={grid} aria-label={label}>
                  {!cards.length &&
                    (id === "prop" || !filteredGroups[id].length) &&
                    (id === "prop" || !allowCreate) &&
                    !plan.isLoading && (
                      <Typeset as="span" className={styles.libraryEmpty}>
                        暂无素材
                      </Typeset>
                    )}
                  {cards.map(
                    ({
                      entry,
                      image,
                      count,
                      role,
                      display,
                      cardID,
                      looks,
                      lookID,
                    }) => (
                      <div className={styles.assetSlot} key={cardID}>
                        {!image ? (
                          <DefinitionCard
                            kind={id}
                            label={display || entry.name || label}
                            role={role}
                            appearances={
                              !lookID ? appearances(id, entry) : undefined
                            }
                            note={
                              count > 0 &&
                              (id === "location" ||
                                (id === "character" && details.data))
                                ? `待补 ${count} 个${id === "character" ? "形象" : "子场景图"}`
                                : undefined
                            }
                            onOpen={() =>
                              setInspect({ entry, kind: id, look: lookID })
                            }
                          />
                        ) : (
                          <Button
                            className={styles.assetCard}
                            aria-label={display}
                            variant="ghost"
                            onClick={() =>
                              setInspect({ entry, kind: id, look: lookID })
                            }
                          >
                            <span className={styles.assetCover}>
                              <ProjectMediaPreview
                                projectID={projectID}
                                id={image}
                                kind="image"
                                compact
                                interactive={false}
                                fit="contain"
                              />
                              {role && <Badge>{role}</Badge>}
                            </span>
                            <span title={display}>{display}</span>
                            {id === "character" &&
                              count === 0 &&
                              layout !== "expanded" && (
                                <Typeset as="span">
                                  {Math.max(1, looks.length)} 个形象
                                </Typeset>
                              )}
                            {(id === "location" ||
                              (id === "character" && details.data)) &&
                              count > 0 && (
                                <Typeset as="span" className={styles.missing}>
                                  请完善 {count} 个
                                  {id === "character" ? "形象" : "子场景图"}
                                </Typeset>
                              )}
                          </Button>
                        )}
                        {writable && entry.head?.id && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                aria-label={"打开" + display + "操作菜单"}
                                size="icon-sm"
                                variant="ghost"
                              >
                                <Ellipsis />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                              align="end"
                              sideOffset={6}
                              className="w-44 p-1.5"
                            >
                              {id === "character" &&
                                entry.head.current_version_id &&
                                entry.head.confirmed_version_id ===
                                  entry.head.current_version_id && (
                                  <DropdownMenuItem
                                    disabled={write.locked}
                                    onSelect={() =>
                                      setSheet({ entry, look: lookID })
                                    }
                                  >
                                    角色三视图
                                  </DropdownMenuItem>
                                )}
                              {writable &&
                                entry.head?.id &&
                                entry.head.confirmed_version_id !==
                                  entry.head.current_version_id && (
                                  <DropdownMenuItem
                                    disabled={write.locked}
                                    onSelect={() => {
                                      const key = crypto.randomUUID();
                                      const head = entry.head!;
                                      void write.submit(async ({ signal }) => {
                                        const result = await confirmBibleEntry(
                                          {
                                            pid: projectID,
                                            kind: id,
                                            id: head.id!,
                                          },
                                          { expected_revision: head.revision },
                                          {
                                            signal,
                                            headers: { "Idempotency-Key": key },
                                          },
                                        );
                                        if (
                                          result.entry_id !== head.id ||
                                          result.version_id !==
                                            head.current_version_id
                                        )
                                          throw new RequestError(
                                            "invalid_receipt",
                                          );
                                        await entities.mutate();
                                      });
                                    }}
                                  >
                                    确认{label}设定
                                  </DropdownMenuItem>
                                )}
                              {writable && entry.head?.id && (
                                <DropdownMenuItem
                                  variant="destructive"
                                  disabled={write.locked}
                                  onSelect={() => {
                                    if (id === "character") {
                                      removeEntry({ kind: id, entry });
                                    } else {
                                      setRemoving({ kind: id, entry });
                                    }
                                  }}
                                >
                                  <Trash2 data-icon="inline-start" />
                                  删除
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </div>
                    ),
                  )}
                  {allowCreate && id !== "prop" && (
                    <LibraryCreate
                      disabled={write.locked}
                      uploading={id === "character" && roleUploading}
                      autoUpload={id === "character"}
                      label={label}
                      caption={
                        id === "location" ? "去画布创建" : "在画布中创建"
                      }
                      create={() => void insert()}
                      upload={openFile}
                      pick={() => setPicking(true)}
                    />
                  )}
                </div>
              </>
            )}
          </TabsContent>
        ))}
      </Tabs>
      {active && (all || tab === "character") && sheet && writable && (
        <CharacterTurnaround
          key={sheet.entry.head?.id}
          owner={owner}
          projectID={projectID}
          entry={sheet.entry}
          initialLook={sheet.look}
          images={media.data ?? []}
          close={() => setSheet(undefined)}
          generate={onGenerate}
          refresh={() => groups.character.mutate()}
        />
      )}
      {active && inspect && (all || tab === inspect.kind) && (
        <AssetDetail
          key={inspect.entry.head?.id}
          owner={owner}
          entry={inspect.entry}
          lookID={inspect.look}
          episodes={episodes}
          pid={projectID}
          kind={inspect.kind}
          library={
            inspect.kind === "character"
              ? undefined
              : {
                  episode: selected?.id,
                  items: ids.length ? allPlans.data : [],
                  locked: write.locked,
                  retry: allPlans.error
                    ? () => void allPlans.mutate()
                    : undefined,
                  adopt: writable ? adoptImage : undefined,
                }
          }
          close={() => setInspect(undefined)}
          generate={
            writable && !write.locked && inspect.kind !== "character"
              ? onGenerate
              : undefined
          }
          openCanvas={
            writable && canvasID && !write.locked
              ? () => openAssetCanvas(inspect.kind, inspect.entry)
              : undefined
          }
          onSheet={
            inspect.kind === "character" &&
            writable &&
            !write.locked &&
            inspect.entry.head?.current_version_id &&
            inspect.entry.head.current_version_id ===
              inspect.entry.head.confirmed_version_id
              ? (look) => setSheet({ entry: inspect.entry, look })
              : undefined
          }
        />
      )}
      {tab === "character" && roleUploadError && (
        <FeedbackToast
          message={roleUploadError}
          onDismiss={() => setRoleUploadError("")}
        />
      )}
      {!removing && writeFeedback}
      {removing && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !write.locked) setRemoving(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogTitle>删除「{removing.entry.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              该设定将从资产库移除。
            </AlertDialogDescription>
            {writeFeedback}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={write.locked}>
                取消
              </AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={write.locked}
                onClick={() => removeEntry(removing)}
              >
                {write.pending ? "处理中…" : "删除"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      <Input
        className="hidden"
        type="file"
        id={inputID}
        accept={extensions.map((e) => "." + e).join(",")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          if (tab === "character") uploadRole(file);
          else setUpload(file);
        }}
      />
      {picking && (
        <ProjectAssetDialog
          projectID={projectID}
          initialKind={kindForPicker}
          allowedKinds={[kindForPicker]}
          selectionLimit={canSelectMultiple ? undefined : 1}
          dramaLibrary
          onUnifiedSubject={
            tab === "character"
              ? (subject) => {
                  if (!canvasID)
                    throw new Error("项目画布尚未就绪，请稍后重试");
                  return addRole({
                    source: "library",
                    canvas_id: canvasID,
                    subject_id: subject.id,
                    subject_version_id: subject.version_id,
                  });
                }
              : undefined
          }
          dialogTitle="资产库"
          confirmLabel="确认"
          onClose={() => setPicking(false)}
          onAdd={async (assets, urls) => {
            const [asset] = assets;
            if (!asset?.id) return;
            if (!canSelectMultiple || assets.length === 1) {
              await insert(asset, urls?.get(asset.id));
              return;
            }
            const mediaBatch = assets.map((item) => {
              if (
                !item.id ||
                item.project_id !== projectID ||
                item.kind !== kindForPicker
              )
                throw new Error("素材与当前分类不符");
              return canvasAssetPayload(item, urls?.get(item.id));
            });
            setPicking(false);
            onCanvas(undefined, { type: kindForPicker, mediaBatch });
          }}
        />
      )}
      {upload && (
        <UploadDialog
          projectID={projectID}
          initialFile={upload}
          acceptedExtensions={extensions}
          onClose={() => setUpload(undefined)}
          onUploaded={async (asset) => {
            if (!asset) throw new Error("上传未返回素材");
            void media.mutate();
            if (tab === "location") {
              await addScene(
                {
                  type: "subject",
                  primary: projectSubjectMedia(asset, projectID),
                },
                false,
              );
            } else {
              setUpload(undefined);
            }
          }}
        />
      )}
    </section>
  );
}
