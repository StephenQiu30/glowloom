"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import {
  ArrowDown,
  Crop,
  Download,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Layers,
  Maximize2,
  Plus,
  RotateCw,
  Trash2,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { Button } from "@/components/ui/button";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverAnchor,
} from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ProjectMediaPicker } from "@/components/media/project-media";
import { validateUpload } from "@/components/media/library";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { uploadMediaAsset } from "@/api/media";
import { readProjectImageBytes } from "@/components/canvas/lib/canvas-file-preview";
import { isProjectID } from "@/components/projects/project";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { createCanvasNode } from "../lib/canvas-node-factory";
import { CanvasMediaSelectionContext } from "../lib/canvas-media-selection";
import type { CanvasNodeData } from "../types/canvas";
import {
  addBoardImage,
  layerBoard,
  withLayerBoard,
  type BoardImage,
  type LayerBoard,
} from "./layer-document";
import { renderLayerFile } from "./layer-export";
import { LayerStage } from "./layer-stage";
import "./layers.css";

import { DownloadButton } from "@/components/media/download-button";
import { toast } from "@/components/feedback/notification";
const CropDialog = dynamic(() =>
  import("../nodes/canvas-node-crop-dialog").then(
    (m) => m.CanvasNodeCropDialog,
  ),
);
const RichGeneration = dynamic(() =>
  import("@/components/generation/rich-generation").then(
    (m) => m.RichGeneration,
  ),
);
type UploadItem = { file: File; key: string; asset?: API.AssetSummary };
type Output = {
  signature: string;
  key: string;
  asset?: API.AssetSummary;
  nodeID: string;
  edgeID: string;
};

export function CanvasLayerEditor({
  client,
  nodeID,
  projectID,
  nodeSelected = true,
}: {
  nodeSelected?: boolean;
  client: CanvasYjsLiveSession;
  nodeID: string;
  projectID: string;
}) {
  const { context: requestContext } = useRequestContextOwner(client);
  const view = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  const current = view.document?.nodes.find((n) => n.id === nodeID);
  const [editing, setEditing] = useState(false),
    [picker, setPicker] = useState(false),
    [selected, setSelected] = useState<string>();
  const [cropTarget, setCropTarget] = useState<{
    layer: BoardImage;
    url: string;
    width: number;
    height: number;
  } | null>(null);
  const [upload, setUpload] = useState<UploadItem[]>([]),
    [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [fusion, setFusion] = useState<{
    asset: API.AssetSummary;
    prompt: string;
  } | null>(null);
  const input = useRef<HTMLInputElement>(null),
    task = useRef<AbortController | null>(null),
    output = useRef<Output | null>(null);
  const fusionOutputs = useRef(
    new Map<string, { nodeID: string; edgeID: string }>(),
  );
  const selectCanvas = useContext(CanvasMediaSelectionContext);
  useEffect(() => () => task.current?.abort(), [client, nodeID, projectID]);
  const writable = view.writable && !view.migration;
  function live() {
    const state = client.getSnapshot(),
      node = state.document?.nodes.find((n) => n.id === nodeID);
    if (
      !state.document ||
      !state.writable ||
      state.migration ||
      node?.type !== "layer_editor" ||
      !requestContext.isCurrent()
    )
      throw new Error("画布已切换或当前没有编辑权限");
    return { graph: state.document, node };
  }
  function update(change: (n: CanvasNodeData) => CanvasNodeData) {
    const { graph, node } = live();
    const next = change(node);
    const graphAfter = {
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === nodeID ? next : n)),
    };
    if (!client.canAccept(graphAfter)) throw new Error("画布修改尚未保存");
    client.change(graphAfter, true);
    const saved = client
      .getSnapshot()
      .document?.nodes.find((n) => n.id === nodeID);
    if (
      !saved ||
      JSON.stringify(layerBoard(saved)) !== JSON.stringify(layerBoard(next))
    )
      throw new Error("图层修改尚未保存");
  }
  function changeBoard(change: (b: LayerBoard) => LayerBoard) {
    try {
      update((n) => withLayerBoard(n, change(layerBoard(n))));
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }
  async function run(fn: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return;
    const own = new AbortController();
    task.current = own;
    setBusy(true);
    setError("");
    const signal = AbortSignal.any([own.signal, requestContext.signal]);
    try {
      live();
      await fn(signal);
    } catch (e) {
      if (!signal.aborted) setError(message(e));
    } finally {
      if (task.current === own) {
        task.current = null;
        if (!signal.aborted) setBusy(false);
      }
    }
  }
  function add(asset: API.AssetSummary) {
    if (asset.project_id !== projectID) throw new Error("素材不属于当前项目");
    update((n) => addBoardImage(n, asset));
  }
  async function addCanvas(signal: AbortSignal) {
    if (!selectCanvas) return;
    setEditing(false);
    const candidate = await selectCanvas(nodeID, ["image"], signal);
    if (!candidate) return;
    const ref = candidate.documentData?.fileReferences?.find(
      (f) => f.purpose === "CONTENT",
    );
    if (!ref) throw new Error("图片尚未保存");
    const grant = await readProjectMediaPreview(projectID, ref.fileId, signal, {
      expected: { kind: "image", revision: Number(ref.version) },
    });
    signal.throwIfAborted();
    const source = live().graph.nodes.find((n) => n.id === candidate.id);
    if (
      !source?.documentData?.fileReferences?.some(
        (f) => f.fileId === ref.fileId && f.version === ref.version,
      )
    )
      throw new Error("来源图片已经变化，请重新选择");
    add({
      ...grant.asset,
      file_name: candidate.title || grant.asset.file_name,
    });
  }
  async function uploadSelected(signal: AbortSignal) {
    if (!confirmed) throw new Error("请先确认素材使用权限");
    for (const item of upload) {
      const accepted =
        item.asset ??
        (
          await uploadMediaAsset(
            { pid: projectID },
            { local_review_confirmed: confirmed },
            item.file,
            { signal, headers: { "Idempotency-Key": item.key } },
          )
        ).asset;
      signal.throwIfAborted();
      if (!accepted) throw new Error("上传回执缺少图片");
      setUpload((items) =>
        items.map((other) =>
          other.key === item.key ? { ...other, asset: accepted } : other,
        ),
      );
      add(accepted);
      setUpload((items) => items.filter((other) => other.key !== item.key));
    }
  }
  async function insertResult(
    asset: API.AssetSummary,
    ids: { nodeID: string; edgeID: string },
    name: string,
    signal: AbortSignal,
  ) {
    if (
      !isProjectID(asset.id) ||
      asset.kind !== "image" ||
      asset.project_id !== projectID ||
      !asset.revision
    )
      throw new Error("图片结果回执无效");
    signal.throwIfAborted();
    const { graph, node } = live();
    const existing = graph.nodes.find((n) => n.id === ids.nodeID);
    if (
      existing &&
      !existing.documentData?.fileReferences?.some((f) => f.fileId === asset.id)
    )
      throw new Error("输出节点发生变化");
    if (!existing) {
      const image = createCanvasNode(
        "image",
        {
          x: node.position.x + node.width + 220,
          y: node.position.y + node.height / 2,
        },
        undefined,
        graph.nodes,
      );
      image.id = ids.nodeID;
      image.title = (node.title || "图层编辑") + "_" + name;
      image.documentData = {
        id: image.id,
        type: "image",
        nodeTypeVersion: 1,
        title: image.title,
        position: image.position,
        width: image.width,
        height: image.height,
        zIndex: 1,
        fileReferences: [
          {
            referenceKey: asset.id!,
            fileId: asset.id!,
            version: String(asset.revision),
            purpose: "CONTENT",
          },
        ],
      };
      const next = {
        ...graph,
        nodes: [...graph.nodes, image],
        connections: [
          ...graph.connections,
          { id: ids.edgeID, fromNodeId: nodeID, toNodeId: image.id },
        ],
      };
      if (!client.canAccept(next))
        throw new Error("合成图片暂未加入画布，请重试");
      client.change(next, true);
      if (
        !client.getSnapshot().document?.nodes.some((n) => n.id === ids.nodeID)
      )
        throw new Error("合成图片暂未加入画布，请重试");
    }
    await client.waitForSavedSnapshot(
      undefined,
      signal,
      (d) =>
        d.nodes?.some(
          (n) => n.id === ids.nodeID && n.media_ref?.asset_id === asset.id,
        ) === true && d.edges?.some((e) => e.id === ids.edgeID) === true,
    );
  }
  async function produce(signal: AbortSignal) {
    const { node } = live();
    const board = layerBoard(node);
    const signature = JSON.stringify([
      board,
      node.documentData?.fileReferences,
    ]);
    if (output.current?.signature !== signature)
      output.current = {
        signature,
        key: crypto.randomUUID(),
        nodeID: crypto.randomUUID(),
        edgeID: crypto.randomUUID(),
      };
    const receipt = output.current;
    function check() {
      signal.throwIfAborted();
      const current = live().node;
      if (
        JSON.stringify([
          layerBoard(current),
          current.documentData?.fileReferences,
        ]) !== signature
      )
        throw new Error("图层已经变化，请重新确认输出");
    }
    if (!receipt.asset) {
      const file = await renderLayerFile(node, projectID, signal);
      check();
      const result = await uploadMediaAsset(
        { pid: projectID },
        { local_review_confirmed: true },
        file,
        { signal, headers: { "Idempotency-Key": receipt.key } },
      );
      if (
        result.asset?.project_id !== projectID ||
        result.asset?.kind !== "image" ||
        !isProjectID(result.asset.id)
      )
        throw new Error("合成素材回执无效");
      receipt.asset = result.asset;
    }
    check();
    if (board.mode === "fusion") {
      setFusion({ asset: receipt.asset, prompt: board.prompt });
      return;
    }
    await insertResult(receipt.asset, receipt, "合并", signal);
    toast.success("合并图片已加入画布");
  }
  if (!current) return null;
  const board = layerBoard(current),
    files = current.documentData?.fileReferences ?? [],
    chosen = board.images.find((i) => i.key === selected),
    chosenFile = files.find((file) => file.referenceKey === chosen?.key);
  function transform(next: BoardImage, original: BoardImage) {
    changeBoard((b) => {
      if (
        JSON.stringify(b.images.find((i) => i.key === original.key)) !==
        JSON.stringify(original)
      )
        throw new Error("图层已被其他编辑更新，请重试");
      return {
        ...b,
        images: b.images.map((i) => (i.key === next.key ? next : i)),
      };
    });
  }
  const addMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="secondary" disabled={!writable || busy}>
          <Plus />
          添加图片
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={() => input.current?.click()}>
          上传图片
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setPicker(true)}>
          从资产库添加
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!selectCanvas}
          onSelect={() => void run(addCanvas)}
        >
          从画布选择
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const stage = (full: boolean) => (
    <LayerStage
      board={board}
      files={files}
      projectID={projectID}
      selected={selected}
      onSelect={setSelected}
      onMove={transform}
      onAnnotations={(annotations) =>
        changeBoard((b) => {
          if (
            JSON.stringify(b.annotations) !== JSON.stringify(board.annotations)
          )
            throw new Error("标注已更新，请重试");
          return { ...b, annotations };
        })
      }
      readOnly={!writable || busy || (!full && !nodeSelected)}
      toolbarContainer={toolbar}
      annotate={full || (nodeSelected && !editing)}
    />
  );
  const options = (
    <div className="layer-output">
      <Select
        value={board.mode}
        disabled={!writable || busy}
        onValueChange={(v) =>
          changeBoard((b) => ({ ...b, mode: v as LayerBoard["mode"] }))
        }
      >
        <SelectTrigger aria-label="生成方式">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="fusion">融合图片</SelectItem>
          <SelectItem value="merge">合并图层</SelectItem>
        </SelectContent>
      </Select>
      {board.mode === "fusion" ? (
        <Textarea
          aria-label="融合提示词"
          placeholder="请描述融合后的构图、风格与光影"
          value={board.prompt}
          disabled={!writable || busy}
          onChange={(e) =>
            changeBoard((b) => ({
              ...b,
              prompt: e.target.value.slice(0, 4000),
            }))
          }
        />
      ) : (
        <Typeset as="span" className="layer-output-hint">
          调整图层位置或尺寸，合并生成新图片（不消耗积分）
        </Typeset>
      )}
      {board.mode === "merge" && board.images.some((i) => !i.hidden) && (
        <DownloadButton
          filename={(current.title || "图层编辑") + "_合并.png"}
          signal={requestContext.signal}
          load={() =>
            renderLayerFile(live().node, projectID, requestContext.signal)
          }
        >
          <Download />
          下载
        </DownloadButton>
      )}
      <Button
        disabled={
          !writable ||
          busy ||
          (!board.images.some((i) => !i.hidden) && !board.annotations.length)
        }
        onClick={() => void run(produce)}
      >
        {busy ? "正在处理…" : board.mode === "fusion" ? "配置融合生成" : "合并"}
      </Button>
    </div>
  );
  return (
    <>
      <Popover
        open={
          nodeSelected &&
          !editing &&
          !picker &&
          !fusion &&
          !upload.length &&
          board.images.length > 0
        }
      >
        <PopoverAnchor asChild>
          <Card
            className="layer-node gap-0"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            onPointerDown={(e) => {
              if (
                nodeSelected &&
                e.target instanceof Element &&
                e.target.closest("button")
              )
                e.stopPropagation();
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {board.images.length || board.annotations.length ? (
              <>
                {stage(false)}
                <div className="layer-node-controls">
                  {addMenu}
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setEditing(true)}
                  >
                    <Maximize2 />
                    编辑图层
                  </Button>
                </div>
              </>
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Layers />
                  </EmptyMedia>
                  <EmptyDescription>添加图片，创作融合画面</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>{addMenu}</EmptyContent>
              </Empty>
            )}
            {error && !editing && (
              <FeedbackToast message={error} onDismiss={() => setError("")} />
            )}
          </Card>
        </PopoverAnchor>
        <PopoverContent
          className="layer-node-popover"
          data-canvas-shortcuts-ignore
          data-canvas-no-zoom
          side="bottom"
          align="center"
          sideOffset={14}
          collisionPadding={16}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <div className="layer-annotation-tools" ref={setToolbar} />
          {options}
        </PopoverContent>
      </Popover>
      <Input
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        ref={input}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (!files.length) return;
          const invalid = files
            .map(
              (f) =>
                validateUpload(f) ||
                (!f.type.startsWith("image/") ? "仅支持图片" : ""),
            )
            .find(Boolean);
          if (invalid) {
            setError(invalid);
            return;
          }
          if (files.length + board.images.length > 64) {
            setError("每个画板最多可添加 64 张图片");
            return;
          }
          setConfirmed(false);
          setUpload(files.map((file) => ({ file, key: crypto.randomUUID() })));
        }}
      />
      {editing && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setEditing(false);
          }}
        >
          <DialogContent
            className="layer-dialog"
            aria-describedby={undefined}
            data-canvas-shortcuts-ignore
          >
            <DialogHeader>
              <DialogTitle>{current.title || "图层编辑"}</DialogTitle>
            </DialogHeader>
            <div className="layer-workspace">
              <div className="layer-workarea">{stage(true)}</div>
              <ScrollArea className="layer-inspector-scroll" type="auto">
                <aside className="layer-inspector" aria-label="图层设置">
                  {addMenu}
                  <Typeset as="h3">图层 {board.images.length}</Typeset>
                  <div className="layer-list">
                    {board.images.toReversed().map((i) => (
                      <div key={i.key}>
                        <Button
                          variant={i.key === selected ? "secondary" : "ghost"}
                          title={i.name}
                          aria-pressed={i.key === selected}
                          onClick={() => setSelected(i.key)}
                        >
                          {i.name}
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          disabled={!writable}
                          aria-label={
                            i.hidden ? "显示" + i.name : "隐藏" + i.name
                          }
                          onClick={() =>
                            transform({ ...i, hidden: !i.hidden }, i)
                          }
                        >
                          {i.hidden ? <EyeOff /> : <Eye />}
                        </Button>
                      </div>
                    ))}
                  </div>
                  {chosen && (
                    <div className="layer-transforms">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="裁剪"
                        title="裁剪"
                        disabled={!writable || busy || !chosenFile}
                        onClick={() =>
                          void run(async (signal) => {
                            if (!chosenFile) return;
                            const grant = await readProjectMediaPreview(
                              projectID,
                              chosenFile.fileId,
                              signal,
                              {
                                expected: {
                                  kind: "image",
                                  revision: Number(chosenFile.version),
                                },
                              },
                            );
                            signal.throwIfAborted();
                            setCropTarget({
                              layer: chosen,
                              url: grant.url,
                              width: grant.asset.width || board.width,
                              height: grant.asset.height || board.height,
                            });
                          })
                        }
                      >
                        <Crop />
                      </Button>
                      {[
                        {
                          name: "上移图层",
                          icon: ArrowUp,
                          act: () => reorder(1),
                        },
                        {
                          name: "下移图层",
                          icon: ArrowDown,
                          act: () => reorder(-1),
                        },
                        {
                          name: "旋转 90°",
                          icon: RotateCw,
                          act: () =>
                            transform(
                              {
                                ...chosen,
                                rotation: (chosen.rotation + 90) % 360,
                              },
                              chosen,
                            ),
                        },
                        {
                          name: "水平翻转",
                          icon: FlipHorizontal2,
                          act: () =>
                            transform(
                              { ...chosen, flipX: !chosen.flipX },
                              chosen,
                            ),
                        },
                        {
                          name: "垂直翻转",
                          icon: FlipVertical2,
                          act: () =>
                            transform(
                              { ...chosen, flipY: !chosen.flipY },
                              chosen,
                            ),
                        },
                        {
                          name: "适应画板",
                          icon: Maximize2,
                          act: () => {
                            const portrait = chosen.rotation % 180 !== 0;
                            const factor = Math.min(
                              board.width /
                                (portrait
                                  ? chosen.height * board.height
                                  : chosen.width * board.width),
                              board.height /
                                (portrait
                                  ? chosen.width * board.width
                                  : chosen.height * board.height),
                            );
                            transform(
                              {
                                ...chosen,
                                x: 0.5,
                                y: 0.5,
                                width: chosen.width * factor,
                                height: chosen.height * factor,
                              },
                              chosen,
                            );
                          },
                        },
                        {
                          name: "删除图层",
                          icon: Trash2,
                          act: () =>
                            changeBoard((b) => ({
                              ...b,
                              images: b.images.filter(
                                (i) => i.key !== chosen.key,
                              ),
                            })),
                        },
                      ].map(({ name, icon: Icon, act }) => (
                        <Button
                          key={name}
                          variant="ghost"
                          size="icon-sm"
                          aria-label={name}
                          title={name}
                          disabled={!writable || busy}
                          onClick={act}
                        >
                          <Icon />
                        </Button>
                      ))}
                      {chosenFile && (
                        <DownloadButton
                          signal={requestContext.signal}
                          filename={chosen.name}
                          load={() =>
                            readProjectImageBytes(
                              projectID,
                              chosenFile.fileId,
                              chosenFile.version,
                              requestContext.signal,
                            )
                          }
                        >
                          <Download />
                          下载原图
                        </DownloadButton>
                      )}
                    </div>
                  )}
                  <div className="layer-dimensions">
                    {(["width", "height"] as const).map((key, index) => (
                      <Label key={key}>
                        {index ? "高度" : "宽度"}
                        <Input
                          type="number"
                          min={1}
                          max={4096}
                          defaultValue={board[key]}
                          key={board[key]}
                          disabled={!writable || busy}
                          onBlur={(e) => {
                            const n = Number(e.currentTarget.value);
                            if (!Number.isInteger(n) || n < 1 || n > 4096) {
                              e.currentTarget.value = String(board[key]);
                              return;
                            }
                            if (n !== board[key])
                              changeBoard((b) => ({
                                ...b,
                                [key]: n,
                                images: b.images.map((i) => ({
                                  ...i,
                                  [key]: (i[key] * b[key]) / n,
                                })),
                              }));
                          }}
                        />
                      </Label>
                    ))}
                  </div>
                </aside>
              </ScrollArea>
            </div>
            <div className="layer-annotation-tools" ref={setToolbar} />
            {options}
            {error && (
              <FeedbackToast message={error} onDismiss={() => setError("")} />
            )}
          </DialogContent>
        </Dialog>
      )}
      {cropTarget && (
        <CropDialog
          open
          dataUrl={cropTarget.url}
          image={cropTarget}
          onClose={() => setCropTarget(null)}
          onConfirm={(crop) => {
            const original = cropTarget.layer;
            transform(
              {
                ...original,
                width:
                  (original.width * crop.width) / (original.crop?.width || 1),
                height:
                  (original.height * crop.height) /
                  (original.crop?.height || 1),
                crop,
              },
              original,
            );
            setCropTarget(null);
          }}
        />
      )}
      {picker && (
        <ProjectMediaPicker
          projectID={projectID}
          kind="image"
          onSelect={(asset) => {
            try {
              add(asset);
              setPicker(false);
            } catch (e) {
              setError(message(e));
            }
          }}
          onClose={() => setPicker(false)}
        />
      )}
      {upload.length > 0 && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !busy) setUpload([]);
          }}
        >
          <DialogContent aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>上传图片</DialogTitle>
            </DialogHeader>
            <Typeset>{upload.map((i) => i.file.name).join("、")}</Typeset>
            <Label>
              <Checkbox
                checked={confirmed}
                onCheckedChange={(v) => setConfirmed(v === true)}
              />
              我有使用权限，且无待授权真人内容。
            </Label>
            {error && (
              <FeedbackToast message={error} onDismiss={() => setError("")} />
            )}
            <Button
              disabled={!confirmed || busy}
              onClick={() => void run(uploadSelected)}
            >
              <Check />
              {busy ? "正在上传…" : "确认上传"}
            </Button>
          </DialogContent>
        </Dialog>
      )}
      {fusion && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setFusion(null);
          }}
        >
          <DialogContent
            aria-describedby={undefined}
            className="layer-fusion-dialog"
          >
            <DialogHeader>
              <DialogTitle>融合图片</DialogTitle>
            </DialogHeader>
            <RichGeneration
              projectID={projectID}
              seed={{
                capability: "image",
                prompt: fusion.prompt,
                reference: { assetID: fusion.asset.id!, kind: "image" },
              }}
              reviewQuote
              onAdopt={async (id, kind) => {
                if (kind !== "image") throw new Error("请选择图片结果");
                const ctx = requestContext;
                const { asset } = await readProjectMediaPreview(
                  projectID,
                  id,
                  ctx.signal,
                  { expected: { kind: "image" } },
                );
                let ids = fusionOutputs.current.get(id);
                if (!ids) {
                  ids = {
                    nodeID: crypto.randomUUID(),
                    edgeID: crypto.randomUUID(),
                  };
                  fusionOutputs.current.set(id, ids);
                }
                await insertResult(asset, ids, "融合", ctx.signal);
              }}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
  function reorder(offset: number) {
    changeBoard((b) => {
      const images = [...b.images],
        from = images.findIndex((i) => i.key === selected),
        to = from + offset;
      if (from < 0 || to < 0 || to >= images.length) return b;
      [images[from], images[to]] = [images[to], images[from]];
      return { ...b, images };
    });
  }
}
function message(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请重试";
}
