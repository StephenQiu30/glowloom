import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { createCanvasNode } from "../lib/canvas-node-factory.ts";
import { directorFingerprint } from "./director-model.ts";
import type { RequestContext } from "@/lib/request";

type DirectorOutputScope = {
  context: RequestContext;
  nodeID: string;
  projectID: string;
  baseline: API.DirectorConfig;
  epoch: string;
  shotKey: string;
};
type OutputTarget = {
  nodeID: string;
  kind: "image" | "video";
  assetID: string;
  version: string;
  confirmed: boolean;
};
const outputAttempts = new WeakMap<
  CanvasYjsLiveSession,
  { context: RequestContext; epoch: string; targets: Map<string, OutputTarget> }
>();

/** Reuses the original target while the same canvas session can confirm its write. */
export async function addDirectorOutputs(
  client: CanvasYjsLiveSession,
  {
    context,
    nodeID: sourceID,
    projectID,
    baseline,
    epoch,
    shotKey,
  }: DirectorOutputScope,
  assets: { asset: API.AssetSummary; outputID: string }[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  context.signal.throwIfAborted();
  const view = client.getSnapshot(),
    graph = view.document,
    source = graph?.nodes.find((node) => node.id === sourceID);
  if (
    !graph ||
    !source ||
    !view.writable ||
    view.migration ||
    client.getDocumentEpoch() !== epoch ||
    directorFingerprint(source.serviceData?.config?.director) !==
      directorFingerprint(baseline)
  )
    throw new Error("场景或画布版本已变化，请重新添加");
  let attempts = outputAttempts.get(client);
  if (!attempts || attempts.context !== context || attempts.epoch !== epoch) {
    attempts = { context, epoch, targets: new Map() };
    outputAttempts.set(client, attempts);
  }
  const nodes = [...graph.nodes];
  const expectedOutputs: OutputTarget[] = [];
  const newTargets = new Map<string, OutputTarget>();
  for (const [index, { asset, outputID }] of assets.entries()) {
    const { id: assetID, kind, revision } = asset;
    if (
      asset.project_id !== projectID ||
      !assetID ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision <= 0 ||
      (kind !== "image" && kind !== "video")
    )
      throw new Error("素材身份无效");
    const key = JSON.stringify([projectID, sourceID, shotKey, outputID]);
    const version = String(revision);
    const recorded = newTargets.get(key) ?? attempts.targets.get(key);
    const existing =
      recorded && nodes.find((node) => node.id === recorded.nodeID);
    const previous = recorded?.confirmed && !existing ? undefined : recorded;
    const target = previous ?? {
      nodeID: crypto.randomUUID(),
      kind,
      assetID,
      version,
      confirmed: false,
    };
    const { nodeID } = target;
    if (target.assetID !== assetID || target.kind !== kind)
      throw new Error("镜头素材与原添加记录不匹配");
    expectedOutputs.push(target);
    if (existing) {
      const ref = existing.documentData?.fileReferences?.find(
        (ref) => ref.purpose === "CONTENT",
      );
      if (
        existing.type !== kind ||
        ref?.fileId !== assetID ||
        ref.version !== target.version
      )
        throw new Error("画布节点已变化，请核对原素材");
      continue;
    }
    if (target.version !== version)
      throw new Error("镜头素材版本已变化，请核对原添加结果");
    if (!previous) newTargets.set(key, target);
    const node = createCanvasNode(
      kind,
      {
        x: source.position.x + source.width + 220 + index * 360,
        y: source.position.y + 140,
      },
      {
        status: "success",
        naturalWidth: asset.width,
        naturalHeight: asset.height,
      },
      nodes,
    );
    node.id = nodeID;
    node.title = asset.file_name ?? "镜头素材";
    node.documentData = {
      id: nodeID,
      type: node.type,
      nodeTypeVersion: 1,
      title: node.title,
      position: node.position,
      width: node.width,
      height: node.height,
      zIndex: 1,
      parameters: { mode: "MANUAL" },
      fileReferences: [
        {
          referenceKey: assetID,
          fileId: assetID,
          version,
          purpose: "CONTENT",
        },
      ],
    };
    nodes.push(node);
  }
  for (const [key, target] of newTargets) attempts.targets.set(key, target);
  if (nodes.length !== graph.nodes.length)
    client.change({ ...graph, nodes }, true);
  const saved = client.getSnapshot().document;
  if (
    expectedOutputs.some(
      ({ nodeID }) => !saved?.nodes.some((node) => node.id === nodeID),
    )
  )
    throw new Error("素材尚未添加到画布，可重试");
  await client.waitForSavedSnapshot(undefined, signal, (document) => {
    const nodes = new Map(document.nodes?.map((node) => [node.id, node]));
    return expectedOutputs.every(({ nodeID, kind, assetID, version }) => {
      const node = nodes.get(nodeID);
      const ref = node?.config?.editor?.files?.find(
        (ref) => ref.purpose === "CONTENT",
      );
      return (
        node?.node_type === kind &&
        node.media_ref?.asset_id === assetID &&
        ref?.fileId === assetID &&
        ref.version === version
      );
    });
  });
  signal.throwIfAborted();
  for (const target of expectedOutputs) target.confirmed = true;
}
