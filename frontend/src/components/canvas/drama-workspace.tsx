import { useEffect, useRef, useState } from "react";
import { getMediaPreview } from "@/api/media";
import { canvasOriginalFile } from "./lib/canvas-original-download";
import { canvasGraphFingerprint } from "@/components/canvas-editor/lib/canvas-json";
import { connectCanvasDocument } from "@/components/canvas-editor/lib/canvas-document-connections";
import { toast } from "@/components/feedback/notification";
import { replaceCanvasNodeAsset } from "@/components/canvas-editor/lib/canvas-asset-replacement";
import { isEmptyCanvasMedia } from "@/components/canvas-editor/lib/canvas-media-source";
import {
  dramaData,
  isDramaKind,
  type CharacterSettings,
  type DramaEpisode,
  type DramaNodeKind,
} from "@/components/canvas-editor/lib/drama-document";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter";
import type { CanvasAssetPicker } from "@/components/canvas-editor/types/canvas-document-integration";
import type {
  CanvasNodeData,
  Position,
} from "@/components/canvas-editor/types/canvas";
import type { CanvasYjsLiveSession } from "./yjs-live-session";
import { DramaAssetDetailsDialog } from "./drama-asset-details";
import { DramaStart } from "./drama-start";
import {
  CharacterControls,
  CharacterDialog,
  DramaAssetCard,
  DramaPropCard,
  DramaAssetMenu,
  type CharacterPanel,
  type AssetAction,
} from "./drama-character";
import {
  assetDetails,
  applyAssetDetails,
  type AssetDetails,
  addCharacterSource,
  bindDramaImage,
  addDramaNode,
  deriveDramaImage,
  derivePropImage,
  applyScenePreset,
  createDramaStartNode,
  updateCharacter,
} from "./drama-nodes";

export function writableDramaGraph(client: CanvasYjsLiveSession) {
  const { document, connected, writable, migration } = client.getSnapshot();
  if (!document || !connected || !writable || migration)
    throw new Error("画布当前不可编辑，请等待连接恢复");
  return document;
}

export function saveDramaGraph(
  client: CanvasYjsLiveSession,
  next: CanvasEditorState,
) {
  if (!client.canAccept(next))
    throw new Error("画布空间不足或有变更待同步，请稍后重试");
  client.change(next, true);
}

export function useDramaWorkspace(
  client: CanvasYjsLiveSession,
  projectID: string,
  enabled: boolean,
  previewOnly: boolean,
  focus: (id: string) => void,
  episodes: readonly DramaEpisode[] = [],
) {
  const assetPickerRef = useRef<CanvasAssetPicker>(null);
  type EditDialog = { id: string; epoch: string | null } & (
    | { kind: CharacterPanel; initial: CharacterSettings }
    | { kind: "description"; initial: AssetDetails }
  );
  const [dialog, setDialog] = useState<EditDialog | null>(null);
  const { connected, writable, migration, document } = client.getSnapshot();
  const request = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [client, enabled, previewOnly, projectID],
  );
  const disabled =
    reading || !enabled || previewOnly || !connected || !writable || migration;

  function attempt<T>(action: () => T) {
    try {
      if (!enabled || previewOnly) return;
      return action();
    } catch (reason) {
      toast.error(
        reason instanceof Error ? reason.message : "画布修改未能保存",
      );
    }
  }
  async function withImage(
    sourceID: string,
    build: (graph: CanvasEditorState) => {
      graph: CanvasEditorState;
      id?: string;
    },
  ) {
    if (!enabled || previewOnly || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setReading(true);
    try {
      const initial = writableDramaGraph(client);
      const epoch = client.getDocumentEpoch();
      const node = initial.nodes.find((n) => n.id === sourceID);
      const pin = node && canvasOriginalFile(node);
      if (!epoch || !pin?.fileId || node?.type !== "image")
        throw new Error("请先确认来源图片");
      const { asset } = await getMediaPreview(
        { pid: projectID, asset_id: pin.fileId },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const graph = writableDramaGraph(client);
      const current = graph.nodes.find((n) => n.id === sourceID);
      const file = current && canvasOriginalFile(current);
      if (
        epoch !== client.getDocumentEpoch() ||
        current?.type !== "image" ||
        file?.fileId !== pin.fileId ||
        file.version !== pin.version ||
        !asset ||
        asset.id !== pin.fileId ||
        asset.project_id !== projectID ||
        asset.kind !== "image" ||
        String(asset.revision) !== String(pin.version)
      )
        throw new Error("来源图片或画布已变化，请重新选择");
      const next = build(graph);
      saveDramaGraph(
        client,
        bindDramaImage(graph, next.graph, sourceID, asset),
      );
      if (next.id) focus(next.id);
    } catch (error) {
      if (!controller.signal.aborted)
        toast.error(
          error instanceof Error ? error.message : "暂时无法确认参考图",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setReading(false);
      }
    }
  }
  function editCharacter(
    id: string,
    patch: Parameters<typeof updateCharacter>[1],
    base?: Extract<EditDialog, { kind: CharacterPanel }>,
  ) {
    const graph = writableDramaGraph(client);
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) throw new Error("角色已不存在");
    const data = dramaData(node);
    if (
      base &&
      (client.getDocumentEpoch() !== base.epoch ||
        data?.kind !== "character" ||
        canvasGraphFingerprint(base.initial) !==
          canvasGraphFingerprint(data[base.kind]))
    )
      throw new Error("角色设定已更新，请重新打开后确认");
    if (!client.inputs.canUpdateComposer(id))
      throw new Error("当前提示词正在编辑，请先完成输入或处理草稿");
    const updated = updateCharacter(node, patch);
    saveDramaGraph(client, {
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === id ? updated : n)),
    });
  }
  function source(id: string, type: "image" | "audio") {
    const epoch = client.getDocumentEpoch();
    assetPickerRef.current?.({
      id,
      type,
      insert(asset) {
        const graph = writableDramaGraph(client);
        if (epoch !== client.getDocumentEpoch())
          throw new Error("画布已更换，请重新选择素材");
        const next = addCharacterSource(graph, id, type);
        const nodes = next.graph.nodes.map((n) =>
          n.id === next.id ? replaceCanvasNodeAsset(n, asset) : n,
        );
        const updated = { ...next.graph, nodes };
        if (asset.kind === "image") {
          if (!client.inputs.canUpdateComposer(id))
            throw new Error("请先完成角色的提示词输入");
          saveDramaGraph(
            client,
            bindDramaImage(graph, updated, next.id, {
              id: asset.fileId,
              kind: "image",
              revision: Number(asset.fileVersion),
              project_id: projectID,
            }),
          );
        } else saveDramaGraph(client, updated);
        focus(id);
      },
    });
  }
  function open(id: string, action: AssetAction) {
    attempt(() => {
      const graph = writableDramaGraph(client);
      const node = graph.nodes.find((n) => n.id === id);
      const data = dramaData(node);
      if (!node || !data) throw new Error("节点已变更，请重新选择");
      if (action === "description") {
        setDialog({
          kind: action,
          id,
          epoch: client.getDocumentEpoch(),
          initial: assetDetails(node),
        });
      } else if (action === "upload" || action === "library")
        assetPickerRef.current?.({ id, type: node.type }, action === "upload");
      else if (action === "casting" || action === "wardrobe") {
        if (data.kind === "character")
          setDialog({
            id,
            kind: action,
            initial: data[action],
            epoch: client.getDocumentEpoch(),
          });
      } else if (action !== "audio" && !isEmptyCanvasMedia(node)) {
        void withImage(id, (current) =>
          action === "weather"
            ? { graph: applyScenePreset(current, id, action), id }
            : deriveDramaImage(current, id, action),
        );
      } else if (action === "reference" || action === "audio")
        source(id, action === "reference" ? "image" : "audio");
      else {
        if (!client.inputs.canUpdateComposer(id))
          throw new Error("请先完成当前场景的提示词输入");
        saveDramaGraph(client, applyScenePreset(graph, id, action));
        focus(id);
      }
    });
  }
  function create(type: DramaNodeKind, position?: Position, action?: string) {
    const current = writableDramaGraph(client);
    const { id, graph } = addDramaNode(current, type, position);
    const next =
      action === "profile" || action === "weather" || action === "empty"
        ? applyScenePreset(graph, id, action)
        : graph;
    saveDramaGraph(client, next);
    focus(id);
    if (action === "casting" || action === "wardrobe" || action === "reference")
      open(id, action);
    return id;
  }
  function renderAsset(node: CanvasNodeData, menu: boolean) {
    if (!enabled) return null;
    const data = dramaData(node);
    if (
      !menu &&
      !data &&
      node.type === "image" &&
      node.documentData?.parameters?.values?.assetEvidence
    ) {
      return (
        <DramaPropCard
          disabled={disabled}
          onPrompt={() => focus(node.id)}
          onReference={() => source(node.id, "image")}
          onPick={(upload) =>
            assetPickerRef.current?.({ id: node.id, type: node.type }, upload)
          }
        />
      );
    }
    if (!data || data.kind === "board") return null;
    if (
      menu &&
      data.kind === "scene" &&
      node.documentData?.parameters?.values?.assetEvidence
    )
      return null;
    const hasAudio =
      data.kind === "character" &&
      !!document?.connections.some(
        (e) => e.toNodeId === node.id && e.fromNodeId === data.audioID,
      );
    const props = {
      data,
      disabled,
      hasAudio,
      onAction: (action: Parameters<typeof open>[1]) => open(node.id, action),
    };
    return menu ? (
      <DramaAssetMenu
        {...props}
        onView={(view) => attempt(() => editCharacter(node.id, { view }))}
      />
    ) : (
      <DramaAssetCard
        {...props}
        title={
          node.documentData?.parameters?.values?.assetEvidence
            ? node.title
            : undefined
        }
      />
    );
  }
  return {
    assetPickerRef,
    editDetails: (id: string) => open(id, "description"),
    reading,
    connectImage: (sourceID: string, targetID: string, boardID: string) =>
      void withImage(sourceID, (graph) => {
        if (
          !graph.connections.some(
            (edge) => edge.toNodeId === boardID && edge.fromNodeId === targetID,
          )
        )
          throw new Error("片段已移除，请重新选择");
        if (!client.inputs.canUpdateComposer(targetID))
          throw new Error("请先完成片段提示词输入");
        return { graph: connectCanvasDocument(graph, sourceID, targetID) };
      }),
    create:
      enabled && !previewOnly
        ? (type: DramaNodeKind, position: Position) =>
            attempt(() => create(type, position))
        : undefined,
    start:
      enabled && !disabled && document?.nodes.length === 0 ? (
        <DramaStart
          onCreate={(type, title, prompt) =>
            attempt(() => {
              const graph = writableDramaGraph(client);
              if (graph.nodes.length) return;
              if (isDramaKind(type)) return create(type, undefined, prompt);
              const node = createDramaStartNode(type, title, prompt);
              saveDramaGraph(client, { ...graph, nodes: [node] });
              focus(node.id);
            })
          }
        />
      ) : null,
    dialog:
      enabled && dialog ? (
        dialog.kind === "description" ? (
          <DramaAssetDetailsDialog
            key={dialog.id}
            nodeID={dialog.id}
            initial={dialog.initial}
            nodes={document?.nodes ?? []}
            episodes={episodes}
            disabled={disabled}
            onClose={() => setDialog(null)}
            onSave={(next) =>
              attempt(() => {
                const graph = writableDramaGraph(client);
                const current = assetDetails(
                  graph.nodes.find((n) => n.id === dialog.id),
                );
                if (
                  client.getDocumentEpoch() !== dialog.epoch ||
                  canvasGraphFingerprint(current) !==
                    canvasGraphFingerprint(dialog.initial)
                )
                  throw new Error("资产信息已更新，请重新打开后确认");
                saveDramaGraph(
                  client,
                  applyAssetDetails(graph, dialog.id, next),
                );
                setDialog(null);
                focus(dialog.id);
              })
            }
          />
        ) : (
          <CharacterDialog
            key={dialog.id + dialog.kind}
            initial={dialog.initial}
            disabled={disabled}
            kind={dialog.kind}
            onClose={() => setDialog(null)}
            onApply={(next) =>
              attempt(() => {
                editCharacter(dialog.id, { [dialog.kind]: next }, dialog);
                setDialog(null);
                focus(dialog.id);
              })
            }
          />
        )
      ) : null,
    card(node?: CanvasNodeData) {
      return node && isEmptyCanvasMedia(node) ? renderAsset(node, false) : null;
    },
    deriveProp:
      enabled && !disabled
        ? (id: string, action: "grid" | "character") =>
            void withImage(id, (graph) => derivePropImage(graph, id, action))
        : undefined,
    mediaTools(node: CanvasNodeData) {
      return renderAsset(node, true);
    },
    controls(node?: CanvasNodeData) {
      if (!enabled || !node) return null;
      const data = dramaData(node);
      if (data?.kind !== "character") return null;
      return (
        <CharacterControls
          parsed={Boolean(node.documentData?.parameters?.values?.assetEvidence)}
          data={data}
          disabled={disabled}
          onOpen={(kind) => open(node.id, kind)}
          onChange={(patch) => attempt(() => editCharacter(node.id, patch))}
        />
      );
    },
  };
}
