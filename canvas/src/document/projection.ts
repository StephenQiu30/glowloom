import type {JSONContent} from '@tiptap/core';
import type {CanvasSnapshot, CanvasTextDraft} from '../../types/model.js';
import type {
  ServiceDocument,
  ServiceGraph,
} from '../../types/service-document.js';
import {canonicalJson} from './canonical.js';
import {normalizeRichText} from './rich-text-schema.js';

type JsonRecord = Record<string, unknown>;
type ServiceGraphNode = ServiceGraph['nodes'][number];
type ServiceGraphEdge = ServiceGraph['connections'][number];

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

// In-memory editor DTOs include absent optional properties as undefined. Match
// the wire JSON representation before entering the canonical shared graph.
function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => cloneJson(item ?? null)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, cloneJson(item)]),
    ) as T;
  }
  return value;
}

const equal = (a: unknown, b: unknown): boolean =>
  canonicalJson(a) === canonicalJson(b);
const SERVER_FIELDS = [
  'content_version',
  'input_revision',
  'last_operation_id',
] as const;
const emptyDocument = (): JSONContent => ({
  type: 'doc',
  content: [{type: 'paragraph'}],
});

function textDocument(node: JsonRecord): CanvasTextDraft | undefined {
  const config = isRecord(node.config) ? node.config : undefined;
  const editor = isRecord(config?.editor) ? config.editor : undefined;
  const stored = isRecord(config?.rich_text)
    ? config.rich_text
    : isRecord(editor?.document)
      ? editor.document
      : undefined;
  if (stored) {
    return {schemaVersion: 1, content: normalizeRichText(stored.content)};
  }
  if (node.node_type !== 'text') return undefined;
  const composer = isRecord(config?.composer) ? config.composer : undefined;
  const content = composer?.document ?? {
    type: 'doc',
    content: String(config?.text ?? '')
      .split('\n')
      .map(text => ({
        type: 'paragraph',
        ...(text ? {content: [{type: 'text', text}]} : {}),
      })),
  };
  return {schemaVersion: 1, content: normalizeRichText(content)};
}

/** Go controls authorization/revisions; only graph fields enter the shared document. */
export function serviceSnapshot(
  dto: ServiceDocument,
): CanvasSnapshot<ServiceGraph> {
  if (
    dto.schema_version !== 1 ||
    dto.operation_version !== 1 ||
    !Array.isArray(dto.nodes) ||
    !Array.isArray(dto.edges)
  ) {
    throw Object.assign(new Error('UNSUPPORTED_SERVICE_DOCUMENT'), {
      code: 'UNSUPPORTED_SERVICE_DOCUMENT',
    });
  }
  const nodes: ServiceGraphNode[] = dto.nodes.map(source => {
    const native = cloneJson(source);
    const config = isRecord(native.config) ? native.config : {};
    const editor = isRecord(config.editor) ? config.editor : undefined;
    for (const key of [
      ...SERVER_FIELDS,
      'id',
      'title',
      'x',
      'y',
      'width',
      'height',
      'parent_id',
      'z_index',
    ]) {
      delete native[key];
    }
    const body = textDocument(source);
    for (const key of ['rich_text', 'text', 'format', 'format_version']) {
      delete config[key];
    }
    if (isRecord(config.composer)) {
      delete config.composer.document;
      delete config.composer.references;
      delete config.composer.labelState;
    }
    if (editor) {
      delete editor.document;
      delete editor.parameters;
      if (isRecord(editor.metadata)) delete editor.metadata.referenceLabels;
    }
    const srcConfig = isRecord(source.config) ? source.config : undefined;
    const srcComposer = isRecord(srcConfig?.composer)
      ? srcConfig.composer
      : undefined;
    const srcEditor = isRecord(srcConfig?.editor)
      ? srcConfig.editor
      : undefined;
    const srcMeta = isRecord(srcEditor?.metadata)
      ? srcEditor.metadata
      : undefined;
    const node: ServiceGraphNode = {
      id: String(source.id),
      type:
        source.node_type === 'generation' ? 'config' : String(source.node_type),
      nodeTypeVersion: 1,
      title: String(source.title),
      position: {x: Number(source.x), y: Number(source.y)},
      ...(source.width !== undefined ? {width: Number(source.width)} : {}),
      ...(source.height !== undefined ? {height: Number(source.height)} : {}),
      parentId: typeof source.parent_id === 'string' ? source.parent_id : null,
      zIndex: Number(source.z_index),
      native,
      ...(isRecord(srcMeta?.referenceLabels)
        ? {referenceLabels: cloneJson(srcMeta.referenceLabels)}
        : {}),
      ...(srcComposer && Array.isArray(srcComposer.references)
        ? {references: cloneJson(srcComposer.references as JsonRecord[])}
        : {}),
      ...(srcComposer && isRecord(srcComposer.labelState)
        ? {labelState: cloneJson(srcComposer.labelState)}
        : {}),
      ...(isRecord(srcEditor?.parameters)
        ? {parameters: cloneJson(srcEditor.parameters)}
        : {}),
      ...(body ? {textDocument: body} : {}),
    };
    return node;
  });

  const connections: ServiceGraphEdge[] = dto.edges.map(edge => ({
    id: String(edge.id),
    fromNodeId: String(edge.source_node_id),
    toNodeId: String(edge.target_node_id),
    native: cloneJson(edge),
  }));

  return {
    title: dto.name,
    graph: {
      schemaVersion: 2,
      serviceVersion: 1,
      documentId: dto.id,
      projectId: dto.project_id,
      nodes,
      connections,
    } as ServiceGraph,
  };
}

function composerProjection(
  content: JSONContent,
  original?: JsonRecord,
): JsonRecord {
  // The shared native config intentionally omits the derived document/registry.
  // A newly materialized shell must still project a complete service composer.
  const composer: JsonRecord = {
    schemaVersion: 1,
    document: emptyDocument(),
    references: [],
    modelVersion: null,
    mode: null,
    params: {},
    labelState: {
      highWater: {image: 0, video: 0, audio: 0, subject: 0},
      allocations: {},
    },
    ...cloneJson(original ?? {}),
  };
  const paragraphs: JSONContent[] = [];
  let inline: JSONContent[] = [];
  const flush = (preserveEmpty = false): void => {
    if (inline.length) {
      paragraphs.push({type: 'paragraph', content: inline});
      inline = [];
    } else if (preserveEmpty) {
      // Blank lines are part of the text verified against the Canvas receipt.
      paragraphs.push({type: 'paragraph'});
    }
  };
  const visit = (part: JSONContent): void => {
    if (part.type === 'text' && part.text) {
      inline.push({type: 'text', text: part.text});
    } else if (part.type === 'hardBreak') {
      inline.push({type: 'hardBreak'});
    } else if (part.type === 'reference') {
      inline.push({
        type: 'reference',
        attrs: {referenceId: part.attrs?.referenceId},
      });
    } else if (part.type === 'mention') {
      const text = String(part.attrs?.token ?? part.attrs?.label ?? '');
      if (text) inline.push({type: 'text', text});
    } else {
      for (const child of part.content ?? []) visit(child);
      if (
        part.type &&
        ['paragraph', 'heading', 'codeBlock', 'horizontalRule'].includes(
          part.type,
        )
      ) {
        flush(part.type === 'paragraph');
      }
    }
  };
  visit(content);
  flush();
  composer.document = {
    type: 'doc',
    content: paragraphs.length ? paragraphs : [{type: 'paragraph'}],
  };
  return composer;
}

/** Projection uses the current authorized DTO for server-owned versions, never client claims. */
export function serviceProjection<T extends ServiceDocument>(
  snapshot: CanvasSnapshot<ServiceGraph>,
  base: T,
): T {
  if (
    snapshot.graph.serviceVersion !== 1 ||
    snapshot.graph.documentId !== base.id ||
    snapshot.graph.projectId !== base.project_id
  ) {
    throw Object.assign(new Error('DOCUMENT_IDENTITY_MISMATCH'), {
      code: 'DOCUMENT_IDENTITY_MISMATCH',
    });
  }
  const graphConnections: ServiceGraphEdge[] = snapshot.graph.connections;
  return {
    // Rows are rebuilt below. Clone header metadata without traversing the
    // previous graph and immediately discarding both copies.
    ...cloneJson({...base, nodes: [], edges: []}),
    name: snapshot.title,
    nodes: projectServiceNodes(snapshot.graph.nodes, base.nodes),
    edges: graphConnections.map(edge => ({
      ...cloneJson(edge.native),
      id: edge.id,
      source_node_id: edge.fromNodeId,
      target_node_id: edge.toNodeId,
    })),
  };
}

/** An empty baseline derives changed fields only. It cannot supply versions
 * or restore unchanged source text. Those always come from the locked row. */
export function projectServiceNodes(
  graphNodes: ServiceGraphNode[],
  originals: JsonRecord[],
): JsonRecord[] {
  const previous = new Map<string, JsonRecord>(
    originals.map(node => [String(node.id), node]),
  );
  return graphNodes.map(node => {
    const original = previous.get(node.id);
    const native = cloneJson(node.native);
    const config = isRecord(native.config) ? native.config : {};
    const result: JsonRecord = {
      ...native,
      id: node.id,
      title: node.title,
      x: node.position.x,
      y: node.position.y,
      ...(node.width !== undefined ? {width: node.width} : {}),
      ...(node.height !== undefined ? {height: node.height} : {}),
      parent_id: node.parentId ?? null,
      z_index: node.zIndex,
      config,
    };
    for (const key of SERVER_FIELDS) {
      delete result[key];
      if (original && Object.hasOwn(original, key)) result[key] = original[key];
    }
    const referenceLabels = (node as JsonRecord).referenceLabels;
    if (referenceLabels) {
      const editor = isRecord(config.editor)
        ? config.editor
        : (config.editor = {schemaVersion: 1});
      const metadata = isRecord(editor.metadata)
        ? editor.metadata
        : (editor.metadata = {});
      metadata.referenceLabels = cloneJson(referenceLabels);
    }
    const origConfig = isRecord(original?.config) ? original.config : undefined;
    const origComposer = isRecord(origConfig?.composer)
      ? origConfig.composer
      : undefined;
    if (node.references) {
      const composer = isRecord(config.composer)
        ? config.composer
        : (config.composer = composerProjection(emptyDocument()));
      composer.references = cloneJson(node.references);
      composer.labelState = cloneJson(node.labelState);
    } else if (isRecord(config.composer) && origComposer) {
      // Plain-text promotion can derive a composer before its unchanged
      // registry enters Yjs. A later native-field edit carries only its shell.
      // Explicit shared registries (including []) always take precedence.
      config.composer.references = cloneJson(origComposer.references);
      config.composer.labelState = cloneJson(origComposer.labelState);
    }
    if (node.parameters) {
      const editor = isRecord(config.editor)
        ? config.editor
        : (config.editor = {schemaVersion: 1});
      editor.parameters = cloneJson(node.parameters);
    }
    if (node.textDocument) {
      const old = original && textDocument(original);
      if (
        old &&
        equal(old, node.textDocument) &&
        (!node.references || origComposer)
      ) {
        if (origConfig) {
          for (const key of ['text', 'format', 'format_version']) {
            if (Object.hasOwn(origConfig, key)) {
              config[key] = cloneJson(origConfig[key]);
            }
          }
          if (!config.composer && origComposer) {
            config.composer = cloneJson(origComposer);
          }
          if (isRecord(config.composer) && origComposer) {
            config.composer.document = cloneJson(origComposer.document);
          }
          if (origConfig.rich_text) {
            config.rich_text = cloneJson(origConfig.rich_text);
          }
          const origEditor = isRecord(origConfig.editor)
            ? origConfig.editor
            : undefined;
          if (origEditor?.document) {
            const editor = isRecord(config.editor)
              ? config.editor
              : (config.editor = {schemaVersion: 1});
            editor.document = cloneJson(origEditor.document);
          }
        }
      } else if (result.node_type === 'text') {
        delete config.text;
        config.format = 'tiptap';
        config.format_version = 1;
        config.rich_text = cloneJson(node.textDocument);
        config.composer = composerProjection(
          node.textDocument.content,
          isRecord(config.composer) ? config.composer : undefined,
        );
      } else {
        const editor = isRecord(config.editor)
          ? config.editor
          : (config.editor = {schemaVersion: 1});
        editor.document = cloneJson(node.textDocument);
      }
    }
    // Go omits an empty editor metadata map. Preserve nonempty metadata and
    // accept older shared documents that materialized the empty object.
    const editorObj = isRecord(config.editor) ? config.editor : undefined;
    if (
      editorObj &&
      isRecord(editorObj.metadata) &&
      !Object.keys(editorObj.metadata).length &&
      !asRecord(origConfig?.editor).metadata
    ) {
      delete editorObj.metadata;
    }
    // Go omits empty file lists. Older subject editors stored an empty array.
    if (
      editorObj &&
      Array.isArray(editorObj.files) &&
      editorObj.files.length === 0 &&
      asRecord(origConfig?.editor).files === undefined
    ) {
      delete editorObj.files;
    }
    // TimelineClip serializes unbound nullable fields as null in Go. Older
    // browser editors could leave these keys absent in the shared document.
    const timeline = isRecord(config.timeline) ? config.timeline : undefined;
    if (timeline && Array.isArray(timeline.clips)) {
      for (const clip of timeline.clips) {
        if (!isRecord(clip)) continue;
        clip.node_id ??= null;
        clip.asset_id ??= null;
        clip.source_duration_ms ??= null;
      }
    }
    return result;
  });
}
