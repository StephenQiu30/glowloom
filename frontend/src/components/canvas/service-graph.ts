import { isLayerBoard } from "@/components/canvas-editor/layers/layer-document";
import { stickyNoteType } from "@/components/canvas-editor/lib/canvas-sticky-note.ts";
import type { JSONContent } from "@tiptap/core";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";
import type {
  CanvasNodeData,
  CanvasConnection,
} from "@/components/canvas-editor/types/canvas.ts";
import {
  textToDocument,
  documentText,
  parseRichTextDocument,
} from "@/components/canvas-editor/runtime/components/editor/lib/rich-text-document.ts";
import {
  emptyPromptDraft,
  validatePromptDraft,
  type PromptDraft,
  type PromptInline,
} from "@/components/generation/prompt-document";
import { isProjectID } from "@/components/projects/project";
import { revision, validateHistoricalSnapshot } from "./service-document";

// Mirror domain.Node.Footprint when older documents lack both dimensions.
// This is display geometry only. The original DTO and its Yjs hash stay intact.
function legacyFootprint(node: API.NodeDTO): API.NodeDTO {
  if (node.width != null || node.height != null) return node;
  switch (node.node_type) {
    case "group":
      return { ...node, width: 760, height: 480 };
    case "video":
    case "video_generation":
      return { ...node, width: 560, height: 315 };
    case "config":
    case "generation":
      return { ...node, width: 624, height: 352 };
    case "timeline":
      return { ...node, width: 640, height: 360 };
    case "subject":
      return { ...node, width: 352, height: 352 };
    case "cinema_studio":
      return { ...node, width: 400, height: 280 };
    case "director":
      return { ...node, width: 480, height: 320 };
    default:
      return { ...node, width: 320, height: 320 };
  }
}

export function serviceGraph(
  dto: API.DocumentDTO,
  canvasID: string,
  projectID: string,
): CanvasEditorState {
  if (
    dto.id !== canvasID ||
    dto.project_id !== projectID ||
    !dto.permissions?.read ||
    dto.schema_version !== 1 ||
    dto.operation_version !== 1 ||
    !Array.isArray(dto.nodes) ||
    !Array.isArray(dto.edges)
  )
    throw new Error("画布身份或协议不匹配，已停止编辑");
  revision(dto.revision);
  const projected = dto.nodes.map(legacyFootprint);
  validateHistoricalSnapshot({ ...dto, nodes: projected });
  const nodes = projected.map((node): CanvasNodeData => {
    const composer = node.config?.composer as PromptDraft | undefined;
    if (composer) validatePromptDraft(composer);
    const nodeType =
      node.node_type === "group" &&
      isLayerBoard(node.config?.editor?.parameters?.values?.layerBoard)
        ? "layer_editor"
        : node.node_type === "image_generation"
          ? "image"
          : node.node_type === "video_generation"
            ? "video"
            : node.node_type === "generation"
              ? "config"
              : node.node_type!;
    const editor = node.config?.editor;
    const stored = node.config?.rich_text ?? editor?.document;
    const richText = stored
      ? parseRichTextDocument(stored)
      : composer
        ? { schemaVersion: 1 as const, content: composer.document }
        : {
            schemaVersion: 1 as const,
            content: textToDocument(node.config?.text ?? ""),
          };
    const files = (editor?.files ??
      []) as CanvasContract.CanvasFileReferenceDTO[];
    const assetID = node.media_ref?.asset_id;
    const fileReferences =
      assetID && !files.some((file) => file.purpose === "CONTENT")
        ? [
            ...files,
            {
              referenceKey: assetID,
              fileId: assetID,
              version: node.content_version ?? "1",
              purpose: "CONTENT" as const,
            },
          ]
        : files;
    return {
      id: node.id!,
      type: nodeType,
      title: node.title ?? "",
      position: { x: node.x!, y: node.y! },
      width: node.width!,
      height: node.height!,
      serviceData: structuredClone(node),
      documentData: {
        id: node.id!,
        type: nodeType,
        nodeTypeVersion: 1,
        title: node.title ?? "",
        position: { x: node.x!, y: node.y! },
        width: node.width!,
        height: node.height!,
        zIndex: node.z_index ?? 0,
        parentId: node.parent_id ?? undefined,
        collapsed: node.config?.collapsed,
        ...(node.node_type === "text" || editor?.document
          ? { textDocument: richText }
          : {}),
        parameters: (editor?.parameters as
          CanvasContract.CanvasNodeParametersDTO | undefined) ?? {
          mode: node.node_action === "generate" ? "GENERATE" : "MANUAL",
        },
        ...(editor || fileReferences.length ? { fileReferences } : {}),
      },
      metadata: {
        freeResize: !["image", "video"].includes(nodeType),
        prompt: node.config?.draft?.prompt ?? node.config?.generation?.prompt,
        groupId: node.parent_id ?? undefined,
        content:
          node.node_type === "text" || node.node_type === stickyNoteType
            ? documentText(richText.content)
            : "",
        ...(node.node_type === "text" ? { richText } : {}),
        ...(editor?.document ? { richText } : {}),
        ...editor?.metadata,
        status: "idle",
      },
    };
  });
  const connections: CanvasConnection[] = dto.edges.map((edge) => ({
    id: edge.id!,
    fromNodeId: edge.source_node_id!,
    toNodeId: edge.target_node_id!,
    serviceData: structuredClone(edge),
    ...(edge.binding && "schemaVersion" in edge.binding
      ? {
          documentData: {
            fromPortId: edge.binding.fromPortId,
            toPortId: edge.binding.toPortId,
            purpose: edge.binding.purpose,
            order: edge.binding.order,
            binding: edge.binding.binding,
            id: edge.id!,
            fromNodeId: edge.source_node_id!,
            toNodeId: edge.target_node_id!,
          } as CanvasContract.CanvasDocumentConnectionDTO,
        }
      : {}),
  }));
  return {
    nodes,
    connections,
    backgroundMode: "dots",
    showImageInfo: false,
    viewport: { x: 0, y: 0, k: 1 },
  };
}

/** Formatting is stored with its complete, unchanged binding registry in one CAS field. */
export function richTextConfig(node: CanvasNodeData) {
  const original = node.serviceData?.config;
  const richText = parseRichTextDocument(
    node.metadata?.richText ?? {
      schemaVersion: 1,
      content: textToDocument(node.metadata?.content ?? ""),
    },
  );
  const composer: PromptDraft = original?.composer
    ? structuredClone(original.composer as PromptDraft)
    : emptyPromptDraft();
  const paragraphs: PromptDraft["document"]["content"] = [];
  let inline: PromptInline[] = [];
  function flush() {
    if (inline.length) {
      paragraphs.push({ type: "paragraph", content: inline });
      inline = [];
    }
  }
  function visit(part: JSONContent) {
    if (part.type === "text" && part.text)
      inline.push({ type: "text", text: part.text });
    else if (part.type === "hardBreak") inline.push({ type: "hardBreak" });
    else if (part.type === "reference")
      inline.push({
        type: "reference",
        attrs: { referenceId: String(part.attrs?.referenceId) },
      });
    else if (part.type === "mention")
      inline.push({
        type: "text",
        text: String(part.attrs?.token ?? part.attrs?.label ?? ""),
      });
    else {
      for (const child of part.content ?? []) visit(child);
      if (
        ["paragraph", "heading", "codeBlock", "horizontalRule"].includes(
          part.type ?? "",
        )
      )
        flush();
    }
  }
  visit(richText.content);
  flush();
  composer.document = {
    type: "doc",
    content: paragraphs.length ? paragraphs : [{ type: "paragraph" }],
  };
  validatePromptDraft(composer);
  return { format: "tiptap", format_version: 1, composer, rich_text: richText };
}
function contentConfig(config: API.NodeConfig = {}) {
  return Object.fromEntries(
    Object.entries(config).filter(([key]) =>
      ["text", "composer", "format", "format_version", "rich_text"].includes(
        key,
      ),
    ),
  );
}
const metadataFields = new Set([
  "colorTags",
  "textBackground",
  "fontSize",
  "prompt",
  "composerContent",
  "generationMode",
  "generationType",
  "model",
  "reasoningEffort",
  "size",
  "quality",
  "background",
  "count",
  "textCount",
  "seconds",
  "vquality",
  "generateAudio",
  "watermark",
  "videoMode",
  "audioVoice",
  "audioFormat",
  "audioSpeed",
  "audioInstructions",
  "freeResize",
  "interactive",
]);
function editorConfig(node: CanvasNodeData): API.EditorConfig {
  const parameters = node.documentData?.parameters;
  return {
    schemaVersion: 1,
    parameters: parameters
      ? {
          ...parameters,
          modelSelection: parameters.modelSelection
            ? {
                ...parameters.modelSelection,
                connectionId: String(parameters.modelSelection.connectionId),
              }
            : undefined,
        }
      : {
          mode: ["image", "video"].includes(node.type) ? "GENERATE" : "MANUAL",
        },
    metadata: Object.fromEntries(
      Object.entries(node.metadata ?? {}).filter(
        ([key, value]) => metadataFields.has(key) && value !== undefined,
      ),
    ),
    ...(node.type !== "text" && node.metadata?.richText
      ? { document: node.metadata.richText }
      : {}),
    files: (node.documentData?.fileReferences ?? []).map(
      ({ referenceKey, fileId, version, purpose }) => ({
        referenceKey,
        fileId,
        version,
        purpose,
      }),
    ),
  };
}
function serviceEdge(
  edge: CanvasConnection,
): NonNullable<API.DocumentDTO["edges"]>[number] {
  const data = edge.documentData;
  return {
    ...(edge.serviceData ?? {}),
    id: edge.id,
    edge_type: "annotation",
    source_node_id: edge.fromNodeId,
    target_node_id: edge.toNodeId,
    ...(data
      ? {
          binding: {
            schemaVersion: 1,
            fromPortId: data.fromPortId,
            toPortId: data.toPortId,
            purpose: data.purpose,
            order: data.order,
            binding: data.binding,
          },
        }
      : {}),
  };
}
type ProjectionDifference = Record<string, unknown> & { type: string };

// Private local projection conversion. Never transmitted or rebased as operations.
function projectionDifferences(
  before: CanvasEditorState,
  after: CanvasEditorState,
): ProjectionDifference[] {
  const result: ProjectionDifference[] = [];
  const old = new Map(before.nodes.map((n) => [n.id, n]));
  const next = new Map(after.nodes.map((n) => [n.id, n]));
  const oldEdges = new Map(before.connections.map((edge) => [edge.id, edge]));
  const nextEdges = new Set(after.connections.map((edge) => edge.id));
  for (const e of before.connections)
    if (!nextEdges.has(e.id) && next.has(e.fromNodeId) && next.has(e.toNodeId))
      result.push({ type: "disconnect", node_id: e.id });
  for (const node of [...after.nodes].sort(
    (a, b) => Number(b.type === "group") - Number(a.type === "group"),
  )) {
    if (!isProjectID(node.id)) throw new Error("节点身份无效");
    const previous = old.get(node.id);
    const localContent = node.metadata?.content;
    const primary = node.documentData?.fileReferences?.find(
      (ref) => ref.purpose === "CONTENT",
    )?.fileId;
    const oldPrimary = previous?.documentData?.fileReferences?.find(
      (ref) => ref.purpose === "CONTENT",
    )?.fileId;
    if (
      ["image", "video", "audio"].includes(node.type) &&
      localContent &&
      (localContent.startsWith("data:") || localContent.startsWith("blob:")) &&
      localContent !== previous?.metadata?.content &&
      (!primary || primary === oldPrimary)
    )
      throw new Error("本地素材需要上传后保存，修改已保留");
    const set = (path: string[], value: unknown) =>
      result.push({ type: "set", node_id: node.id, path, value });
    if (!previous) {
      const source = node.serviceData;
      const asset = node.documentData?.fileReferences?.find(
        (ref) => ref.purpose === "CONTENT",
      );
      if (
        ![
          "text",
          "group",
          "layer_editor",
          "image",
          "video",
          "audio",
          "config",
          "timeline",
          "subject",
          "director",
          "cinema_studio",
          stickyNoteType,
        ].includes(node.type)
      )
        throw new Error("此节点的保存接口尚未接入，修改已保留");
      result.push({
        type: "create_node",
        node: {
          ...(source ?? {}),
          id: node.id,
          node_type: node.type === "layer_editor" ? "group" : node.type,
          node_action: [
            "timeline",
            "director",
            "cinema_studio",
            stickyNoteType,
          ].includes(node.type)
            ? "tool"
            : "resource",
          title: node.title,
          x: node.position.x,
          y: node.position.y,
          width: node.width,
          height: node.height,
          parent_id: node.metadata?.groupId ?? null,
          z_index: node.documentData?.zIndex ?? (node.type === "group" ? 0 : 1),
          config:
            node.type === "group" || node.type === "layer_editor"
              ? {
                  collapsed: node.documentData?.collapsed ?? false,
                  ...(source?.config?.container
                    ? { container: source.config.container }
                    : {}),
                  editor: editorConfig(node),
                }
              : {
                  ...(node.type === "text" ? richTextConfig(node) : {}),
                  ...(source?.config?.cinema_kit
                    ? { cinema_kit: source.config.cinema_kit }
                    : {}),
                  ...(node.type === "timeline"
                    ? { timeline: source?.config?.timeline }
                    : {}),
                  ...(node.type === "director"
                    ? { director: source?.config?.director }
                    : {}),
                  ...(node.type === "subject"
                    ? { subject: source?.config?.subject }
                    : {}),
                  ...(source?.config?.draft
                    ? { draft: structuredClone(source.config.draft) }
                    : {}),
                  editor: editorConfig(node),
                },
          ...(asset ? { media_ref: { asset_id: asset.fileId } } : {}),
        },
      });
      continue;
    }
    if (node.type !== previous.type) throw new Error("不能改变已有节点类型");
    if (
      JSON.stringify(node.serviceData?.config?.cinema_kit) !==
      JSON.stringify(previous.serviceData?.config?.cinema_kit)
    ) {
      if (
        node.type === "cinema_studio" &&
        !node.serviceData?.config?.cinema_kit
      )
        throw new Error("工具箱节点设置不能为空");
      set(
        ["config", "cinema_kit"],
        node.serviceData?.config?.cinema_kit ?? null,
      );
    }

    if (
      node.type === "group" &&
      JSON.stringify(node.serviceData?.config?.container) !==
        JSON.stringify(previous.serviceData?.config?.container)
    ) {
      set(["config", "container"], node.serviceData?.config?.container ?? null);
    }
    if (
      node.type === "timeline" &&
      JSON.stringify(node.serviceData?.config?.timeline) !==
        JSON.stringify(previous.serviceData?.config?.timeline)
    ) {
      const timeline = node.serviceData?.config?.timeline;
      if (!timeline) throw new Error("时间线配置不能被移除");
      set(["config", "timeline"], timeline);
    }
    if (
      node.type === "subject" &&
      JSON.stringify(node.serviceData?.config?.subject) !==
        JSON.stringify(previous.serviceData?.config?.subject)
    ) {
      const subject = node.serviceData?.config?.subject;
      if (!subject) throw new Error("主体配置不能被移除");
      set(["config", "subject"], subject);
    }
    if (
      node.type === "director" &&
      JSON.stringify(node.serviceData?.config?.director) !==
        JSON.stringify(previous.serviceData?.config?.director)
    ) {
      const director = node.serviceData?.config?.director;
      if (!director) throw new Error("导演场景不能被移除");
      set(["config", "director"], director);
    }
    const draft = node.serviceData?.config?.draft;
    const oldDraft = previous.serviceData?.config?.draft;
    if (JSON.stringify(draft) !== JSON.stringify(oldDraft)) {
      if (!draft?.composer) throw new Error("生成输入不能被移除");
      validatePromptDraft(draft.composer);
      result.push({
        type: "set",
        node_id: node.id,
        path: ["config", "draft"],
        expected_exists: true,
        expected: oldDraft ? { draft: oldDraft } : {},
        value: { draft },
      });
    }
    // Legacy resource cards have no editor block. The first composer draft
    // must introduce both fields in one edit, leaving the resource intact.
    if (
      (draft && !oldDraft && !previous.serviceData?.config?.editor) ||
      JSON.stringify(editorConfig(node)) !==
        JSON.stringify(editorConfig(previous))
    ) {
      result.push({
        type: "set",
        node_id: node.id,
        path: ["config", "editor"],
        expected_exists: !!previous.serviceData?.config?.editor,
        ...(previous.serviceData?.config?.editor
          ? { expected: previous.serviceData.config.editor }
          : {}),
        value: editorConfig(node),
      });
    }
    if (node.documentData?.zIndex !== previous.documentData?.zIndex)
      set(["z_index"], node.documentData?.zIndex ?? 0);
    if (node.title !== previous.title) set(["title"], node.title);
    if (
      node.position.x !== previous.position.x ||
      node.position.y !== previous.position.y
    )
      set(["position"], node.position);
    if (node.width !== previous.width || node.height !== previous.height)
      set(["size"], { width: node.width, height: node.height });
    if (node.metadata?.groupId !== previous.metadata?.groupId)
      set(["parent_id"], node.metadata?.groupId ?? null);
    if (
      node.type === "group" &&
      node.documentData?.collapsed !== previous.documentData?.collapsed
    )
      set(["config", "collapsed"], node.documentData?.collapsed ?? false);
    if (
      node.type === "text" &&
      JSON.stringify(node.metadata?.richText ?? node.metadata?.content) !==
        JSON.stringify(
          previous.metadata?.richText ?? previous.metadata?.content,
        )
    ) {
      result.push({
        type: "set",
        node_id: node.id,
        path: ["config", "text_content"],
        expected_exists: true,
        expected: contentConfig(previous.serviceData?.config),
        value: richTextConfig(node),
      });
    }
    const asset = node.documentData?.fileReferences?.find(
      (ref) => ref.purpose === "CONTENT",
    )?.fileId;
    const oldAsset = previous.documentData?.fileReferences?.find(
      (ref) => ref.purpose === "CONTENT",
    )?.fileId;
    if (asset !== oldAsset)
      result.push({
        type: "replace_media",
        node_id: node.id,
        expected_media_ref: oldAsset ? { asset_id: oldAsset } : { empty: true },
        new_media_ref: asset ? { asset_id: asset } : { empty: true },
      });
  }
  for (const edge of after.connections) {
    const previous = oldEdges.get(edge.id);
    if (!previous) result.push({ type: "connect", edge: serviceEdge(edge) });
    else if (
      JSON.stringify(edge.documentData) !==
        JSON.stringify(previous.documentData) ||
      edge.fromNodeId !== previous.fromNodeId ||
      edge.toNodeId !== previous.toNodeId
    )
      result.push({
        type: "set_edge",
        node_id: edge.id,
        expected: previous.serviceData ?? serviceEdge(previous),
        edge: serviceEdge(edge),
      });
  }
  for (const node of [...before.nodes].sort(
    (a, b) => Number(a.type === "group") - Number(b.type === "group"),
  ))
    if (!next.has(node.id))
      result.push({ type: "delete_node", node_id: node.id });
  return result;
}

export function serviceDocumentFromEditor(
  base: API.DocumentDTO,
  state: CanvasEditorState,
): API.DocumentDTO {
  const next = structuredClone(base);
  const operations = projectionDifferences(
    serviceGraph(base, base.id!, base.project_id!),
    state,
  );
  for (const operation of operations) {
    const id = operation.node_id as string;
    const node = next.nodes!.find((item) => item.id === id);
    switch (operation.type) {
      case "create_node":
        next.nodes!.push(operation.node as API.NodeDTO);
        break;
      case "delete_node":
        next.nodes = next.nodes!.filter((item) => item.id !== id);
        next.edges = next.edges!.filter(
          (edge) => edge.source_node_id !== id && edge.target_node_id !== id,
        );
        break;
      case "disconnect":
        next.edges = next.edges!.filter((edge) => edge.id !== id);
        break;
      case "connect":
        next.edges!.push(operation.edge as API.Edge);
        break;
      case "set_edge":
        next.edges = next.edges!.map((edge) =>
          edge.id === id ? (operation.edge as API.Edge) : edge,
        );
        break;
      case "replace_media":
        if (!node) throw new Error("节点已删除");
        if ((operation.new_media_ref as { empty?: boolean }).empty)
          delete node.media_ref;
        else node.media_ref = operation.new_media_ref as API.MediaRef;
        break;
      case "set": {
        if (!node) throw new Error("节点已删除");
        const path = operation.path as string[];
        if (path[0] === "position" || path[0] === "size")
          Object.assign(node, operation.value);
        else if (path[0] === "config" && path[1] === "text_content") {
          const config = (node.config ??= {});
          for (const key of [
            "text",
            "composer",
            "format",
            "format_version",
            "rich_text",
          ] as const)
            delete config[key];
          Object.assign(config, operation.value);
        } else if (path[0] === "config" && path[1] === "draft") {
          Object.assign((node.config ??= {}), structuredClone(operation.value));
        } else {
          const target = (
            path[0] === "config" ? (node.config ??= {}) : node
          ) as Record<string, unknown>;
          target[path.at(-1)!] = structuredClone(operation.value);
        }
        break;
      }
      default:
        throw new Error("不支持的画布变更");
    }
  }
  return next;
}
