import { isProjectID } from "@/components/projects/project";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import type { CanvasNodeData } from "../types/canvas.ts";
import type { CanvasEditorState } from "../lib/canvas-document-adapter.ts";
import { placeCanvasNode } from "../lib/canvas-work-area.ts";
import { createCanvasNode } from "../lib/canvas-node-factory.ts";
export type CanvasSubjectConfig = {
  version: 1;
  subject_id?: string;
  version_id?: string;
  local?: CanvasSubjectLocal;
};
export function subjectConfig(node: CanvasNodeData): CanvasSubjectConfig {
  const value = node.serviceData?.config?.subject;
  if (
    node.type !== "subject" ||
    !value ||
    value.version !== 1 ||
    Object.keys(value).some(
      (key) => !["version", "subject_id", "version_id", "local"].includes(key),
    ) ||
    (value.subject_id !== undefined) !== (value.version_id !== undefined) ||
    (value.subject_id !== undefined &&
      (!isProjectID(value.subject_id) || !isProjectID(value.version_id)))
  )
    throw new Error("主体节点配置无效");
  if (value.local) requireSubjectLocal(value.local, !!value.subject_id);
  return value as CanvasSubjectConfig;
}
const emptySubjectSize = { width: 352, height: 352 };
export const SUBJECT_REFERENCE_LIMIT = 3;
export type SubjectLayout = {
  primary?: Pick<API.AssetSummary, "kind" | "width" | "height">;
  references?: { asset_id: string; width?: number; height?: number }[];
  description?: string;
  descriptionHeight?: number;
};

function descriptionExtra(text: string, height?: number) {
  // The single-line heading is included in the base size. Only an active
  // editor knows the height of soft wraps, e.g. when pasting a long line.
  if (height) return Math.max(0, Math.min(40, height - 24));
  return Math.min(2, text.split("\n", 3).length - 1) * 20;
}

export function subjectReferenceRatio(
  references: SubjectLayout["references"] = [],
) {
  return Math.max(
    1,
    ...references.map(({ width, height }) =>
      width &&
      height &&
      width > 0 &&
      height > 0 &&
      Number.isFinite(width / height)
        ? Math.min(3, width / height)
        : 1,
    ),
  );
}

function subjectSize(
  config: CanvasSubjectConfig | undefined,
  layout: SubjectLayout,
) {
  const local = config?.local;
  if (!(local ? local.primary : config?.subject_id)) return emptySubjectSize;
  const { primary, descriptionHeight } = layout;
  const ratio =
    primary?.width &&
    primary.height &&
    Number.isFinite(primary.width) &&
    Number.isFinite(primary.height) &&
    primary.width > 0 &&
    primary.height > 0
      ? primary.width / primary.height
      : 1;
  const mediaHeight = Math.round(Math.min(420, Math.max(320, 320 / ratio)));
  const mediaWidth = Math.max(
    120,
    Math.min(640, Math.round(mediaHeight * ratio)),
  );
  const video = (local?.primary?.kind ?? primary?.kind) === "video";
  const references = layout.references?.filter(
    ({ asset_id }) =>
      !local || local.references.some((item) => item.asset_id === asset_id),
  );
  const rail = video
    ? 0
    : Math.round(
        Math.floor((mediaHeight - 4) / 3) * subjectReferenceRatio(references),
      ) + 2;
  return {
    width: mediaWidth + rail + 32,
    height:
      mediaHeight +
      100 +
      descriptionExtra(
        local?.description ?? layout.description ?? "",
        descriptionHeight,
      ),
  };
}

// Moving a card the user has deliberately stacked (or placed in a group)
// changes their layout. Resolve only overlaps introduced by fitting new media.
function fitPosition(
  node: CanvasNodeData,
  size: { width: number; height: number },
  occupied?: readonly CanvasNodeData[],
) {
  if (
    !occupied?.length ||
    node.metadata?.groupId ||
    (size.width <= node.width && size.height <= node.height)
  )
    return node.position;
  const { x, y } = node.position;
  const others = occupied.filter((item) => item.id !== node.id);
  const overlaps = (bounds: { width: number; height: number }) =>
    others.some(
      (item) =>
        item.position.x < x + bounds.width &&
        item.position.x + item.width > x &&
        item.position.y < y + bounds.height &&
        item.position.y + item.height > y,
    );
  if (overlaps(node) || !overlaps(size)) return node.position;
  return placeCanvasNode(
    { x: x + size.width / 2, y: y + size.height / 2 },
    size,
    others,
  );
}

export function setSubjectConfig(
  node: CanvasNodeData,
  config: CanvasSubjectConfig,
  layout: SubjectLayout & {
    previous?: SubjectLayout;
    occupied?: readonly CanvasNodeData[];
  } = {},
): CanvasNodeData {
  const previous = node.serviceData?.config?.subject as
    CanvasSubjectConfig | undefined;
  const before = subjectSize(previous, layout.previous ?? {});
  // Never use natural dimensions to overwrite an explicit resize. A change
  // of the description alone keeps the current primary and all its geometry.
  const sameMedia =
    previous?.local?.primary?.asset_id === config.local?.primary?.asset_id &&
    previous?.subject_id === config.subject_id &&
    previous?.version_id === config.version_id;
  const after = subjectSize(config, {
    primary:
      layout.primary ?? (sameMedia ? layout.previous?.primary : undefined),
    references:
      layout.references ??
      (sameMedia ? layout.previous?.references : undefined),
    description:
      layout.description ??
      (sameMedia ? layout.previous?.description : undefined),
    descriptionHeight: layout.descriptionHeight,
  });
  // Cards saved before aspect-aware layout shared the same default rectangle.
  // Only migrate it on the next explicit media or description edit.
  const oldDefault =
    node.width === 459 &&
    node.height === 420 &&
    (!sameMedia ||
      previous?.local?.description !== config.local?.description ||
      previous?.local?.references.length !== config.local?.references.length);
  const autoSize =
    oldDefault ||
    (node.width === before.width && node.height === before.height);
  return {
    ...node,
    ...(autoSize
      ? { ...after, position: fitPosition(node, after, layout.occupied) }
      : {}),
    serviceData: {
      ...node.serviceData,
      config: {
        ...node.serviceData?.config,
        subject: config,
      } as API.NodeConfig,
    },
  };
}
export const MAX_SUBJECTS_PER_IMPORT = 32;

// Preserve existing names from the library even when they predate the card limit.
export const subjectNameLimit = (original: string) =>
  Math.max(20, Array.from(original).length);

export type ImportedSubjectPin = {
  nodeID: string;
  subjectID: string;
  versionID: string;
};

/** All selected immutable versions enter one canvas transaction. */
export function importCanvasSubjects(
  graph: CanvasEditorState,
  nodeID: string,
  subjects: UnifiedSubject[],
): { graph: CanvasEditorState; pins: ImportedSubjectPin[] } {
  const target = graph.nodes.find((node) => node.id === nodeID);
  if (!target || target.type !== "subject") throw new Error("导入目标已不存在");
  const previous = subjectConfig(target);
  if (
    !subjects.length ||
    subjects.length > MAX_SUBJECTS_PER_IMPORT ||
    new Set(subjects.map((subject) => subject.id)).size !== subjects.length
  )
    throw new Error(`请选择1至${MAX_SUBJECTS_PER_IMPORT}个不同主体`);
  const nodes = [...graph.nodes];
  const pins: ImportedSubjectPin[] = [];
  let nextX = target.position.x;
  subjects.forEach((subject, index) => {
    if (!isProjectID(subject.id) || !isProjectID(subject.version_id))
      throw new Error("主体版本无效");
    const base =
      index === 0
        ? target
        : createCanvasNode(
            "subject",
            {
              x: nextX + emptySubjectSize.width / 2,
              y: target.position.y + emptySubjectSize.height / 2,
            },
            undefined,
            nodes,
          );
    const next = setSubjectConfig(
      { ...base, title: subject.name },
      { version: 1, subject_id: subject.id, version_id: subject.version_id },
      { ...subject, occupied: nodes },
    );
    nextX = next.position.x + next.width + 48;
    if (index === 0) nodes[nodes.indexOf(target)] = next;
    else nodes.push(next);
    pins.push({
      nodeID: next.id,
      subjectID: subject.id,
      versionID: subject.version_id,
    });
  });
  const previousSources = new Set(
    previous.local
      ? subjectLocalMedia(previous.local).flatMap((media) =>
          media.source_node_id ? [media.source_node_id] : [],
        )
      : [],
  );
  return {
    pins,
    graph: {
      ...graph,
      nodes,
      connections: previousSources.size
        ? graph.connections.filter(
            (edge) =>
              edge.toNodeId !== target.id ||
              !previousSources.has(edge.fromNodeId) ||
              !!edge.documentData ||
              edge.serviceData?.edge_type !== "annotation" ||
              !!edge.serviceData.binding ||
              !!edge.serviceData.role,
          )
        : graph.connections,
    },
  };
}

export type CanvasSubjectMedia = {
  asset_id: string;
  asset_revision: number;
  kind: "image" | "video" | "audio";
  binding_id?: string;
  source_node_id?: string;
};
export type CanvasSubjectLocal = {
  description: string;
  primary?: CanvasSubjectMedia;
  references: CanvasSubjectMedia[];
  voice?: { name: string; media: CanvasSubjectMedia };
};
export const MAX_SUBJECT_VOICE_NAME_LENGTH = 512;

export function subjectLocalMedia(local: CanvasSubjectLocal) {
  return [
    ...(local.primary ? [local.primary] : []),
    ...local.references,
    ...(local.voice ? [local.voice.media] : []),
  ];
}
export function requireSubjectLocal(
  value: unknown,
  pinned: boolean,
  mode: "draft" | "persisted" = "persisted",
): CanvasSubjectLocal {
  const local = value as CanvasSubjectLocal;
  if (
    !local ||
    Object.keys(local).some(
      (key) => !["description", "primary", "references", "voice"].includes(key),
    ) ||
    typeof local.description !== "string" ||
    Array.from(local.description).length > 8192 ||
    local.description.includes("\0") ||
    !Array.isArray(local.references) ||
    local.references.length > 120 ||
    (!local.primary && (local.references.length > 0 || local.voice))
  )
    throw new Error("主体局部配置无效");
  if (
    (local.primary && !["image", "video"].includes(local.primary.kind)) ||
    local.references.some((media) => media.kind !== "image") ||
    (local.voice &&
      (Object.keys(local.voice).some(
        (key) => !["name", "media"].includes(key),
      ) ||
        typeof local.voice.name !== "string" ||
        local.voice.media?.kind !== "audio"))
  )
    throw new Error("主体媒体角色无效");
  if (
    mode === "persisted" &&
    local.voice &&
    (!local.voice.name.trim() ||
      Array.from(local.voice.name).length > MAX_SUBJECT_VOICE_NAME_LENGTH ||
      local.voice.name.includes("\0"))
  )
    throw new Error("请填写有效的音色名称");
  const ids = new Set<string>();
  for (const media of subjectLocalMedia(local)) {
    if (
      !media ||
      Object.keys(media).some(
        (key) =>
          ![
            "asset_id",
            "asset_revision",
            "kind",
            "binding_id",
            "source_node_id",
          ].includes(key),
      ) ||
      !isProjectID(media.asset_id) ||
      !Number.isSafeInteger(media.asset_revision) ||
      media.asset_revision < 1 ||
      media.asset_revision > 2147483647 ||
      (media.binding_id !== undefined &&
        (!pinned || !isProjectID(media.binding_id))) ||
      (media.source_node_id !== undefined &&
        (!isProjectID(media.source_node_id) ||
          media.binding_id !== undefined)) ||
      ids.has(media.asset_id)
    )
      throw new Error("主体媒体来源无效或重复");
    ids.add(media.asset_id);
  }
  return local;
}
export function materializeSubject(
  config: CanvasSubjectConfig,
  subject?: UnifiedSubject,
): CanvasSubjectLocal {
  if (config.local) return structuredClone(config.local);
  if (!config.subject_id) return { description: "", references: [] };
  if (
    !subject ||
    subject.id !== config.subject_id ||
    subject.version_id !== config.version_id
  )
    throw new Error("请先读取已固定的主体版本");
  const media = (value: UnifiedSubject["primary"]): CanvasSubjectMedia => ({
    asset_id: value.asset_id,
    asset_revision: value.asset_revision,
    kind: value.kind,
    binding_id: value.binding_id,
  });
  return {
    description: subject.description,
    primary: media(subject.primary),
    references: subject.references.map(media),
    ...(subject.voice
      ? {
          voice: {
            name: subject.voice.name,
            media: media(subject.voice.media),
          },
        }
      : {}),
  };
}
export function localSubjectConfig(
  config: CanvasSubjectConfig,
  local: CanvasSubjectLocal,
): CanvasSubjectConfig {
  requireSubjectLocal(local, !!config.subject_id);
  const bound = subjectLocalMedia(local).some((media) => !!media.binding_id);
  return {
    version: 1,
    ...(bound
      ? { subject_id: config.subject_id, version_id: config.version_id }
      : {}),
    local,
  };
}
export function projectSubjectMedia(
  asset: API.AssetSummary,
  projectID: string,
): CanvasSubjectMedia {
  if (
    asset.project_id !== projectID ||
    !isProjectID(asset.id) ||
    !Number.isSafeInteger(asset.revision) ||
    asset.revision! < 1 ||
    !["image", "video", "audio"].includes(asset.kind ?? "")
  )
    throw new Error("素材来源或版本无效");
  return {
    asset_id: asset.id!,
    asset_revision: asset.revision!,
    kind: asset.kind as CanvasSubjectMedia["kind"],
  };
}
