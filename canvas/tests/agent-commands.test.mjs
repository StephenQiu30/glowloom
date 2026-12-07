import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { computeCandidate } from "../dist/runtime/candidate.js";
import {
  applyCommandCanvasChanges,
  readCanvasDocument,
} from "../dist/document/model.js";

function baseline() {
  const document = {
    id: randomUUID(),
    project_id: randomUUID(),
    name: "创作画布",
    schema_version: 1,
    operation_version: 1,
    revision: "1",
    permissions: { read: true, write: true },
    nodes: [],
    edges: [],
  };
  return {
    documentId: document.id,
    epoch: randomUUID(),
    writerTerm: "1",
    commitSeq: "0",
    document,
  };
}
test("formal semantic command preserves existing Yjs containers and deterministically prepares structured storyboard/timeline deltas", async () => {
  const request = baseline(),
    initial = await computeCandidate("initialize", request),
    textId = randomUUID(),
    timelineId = randomUUID(),
    trackId = randomUUID();
  const projection = {
    ...structuredClone(request.document),
    nodes: [
      {
        id: textId,
        node_type: "text",
        node_action: "resource",
        title: "分镜 1",
        x: 0,
        y: 0,
        parent_id: null,
        z_index: 1,
        content_version: "1",
        config: {
          text: "雨夜。主角走入街道。",
          format: "plain",
          format_version: 1,
        },
      },
      {
        id: timelineId,
        node_type: "timeline",
        node_action: "resource",
        title: "主时间线",
        x: 400,
        y: 0,
        parent_id: null,
        z_index: 2,
        content_version: "1",
        config: {
          timeline: {
            version: 1,
            aspect_ratio: "16:9",
            fps: 25,
            tracks: [
              {
                id: trackId,
                kind: "text",
                label: "字幕",
                locked: false,
                visible: true,
                muted: false,
              },
            ],
            clips: [],
            subtitle_style: {
              font_size: 32,
              color: "#ffffff",
              position: "bottom",
            },
            snapping: true,
          },
        },
      },
    ],
  };
  const command = {
    ...request,
    state: initial.state,
    updateId: randomUUID(),
    projection,
  };
  const prepared = await computeCandidate("commands", command);
  assert.deepEqual(await computeCandidate("commands", command), prepared);
  assert.equal(prepared.projection.nodes.length, 2);
  assert.equal(
    prepared.projection.nodes.find((n) => n.id === timelineId).config.timeline
      .fps,
    25,
  );
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(initial.state, "base64"));
    const previous = Y.decodeStateVector(Y.encodeStateVector(doc));
    Y.applyUpdate(doc, Buffer.from(prepared.appliedUpdate, "base64"));
    for (const [id, clock] of previous)
      assert.ok(Y.decodeStateVector(Y.encodeStateVector(doc)).get(id) >= clock);
    assert.equal(readCanvasDocument(doc).graph.nodes.length, 2);
  } finally {
    doc.destroy();
  }
  const second = {
    ...request,
    state: prepared.state,
    document: {
      ...prepared.projection,
      nodes: [...prepared.projection.nodes].sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    },
    commitSeq: "1",
    updateId: randomUUID(),
    projection: structuredClone(prepared.projection),
  };
  second.projection.nodes.find(
    (n) => n.id === textId,
  ).config.rich_text.content = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "雨夜。主角停下。" }],
      },
    ],
  };
  const edited = await computeCandidate("commands", second);
  assert.equal(
    edited.projection.nodes.find((n) => n.id === textId).config.rich_text
      .content.content[0].content[0].text,
    "雨夜。主角停下。",
  );
  await assert.rejects(
    () =>
      computeCandidate("commands", {
        ...command,
        projection: { ...projection, id: randomUUID() },
      }),
    /INVALID_COMMAND_PROJECTION/,
  );
  await assert.rejects(
    () =>
      computeCandidate("commands", {
        ...command,
        document: { ...request.document, name: "stale mismatch" },
        projection: { ...projection, name: "stale mismatch" },
      }),
    /PROJECTION_DRIFT/,
  );
});

test("appends a storyboard to a legacy canvas with equivalent optional editor and timeline fields", async () => {
  const request = baseline();
  const videoId = randomUUID();
  request.document.nodes.push({
    id: videoId,
    title: "已采用视频",
    node_type: "video",
    node_action: "resource",
    x: 0,
    y: 0,
    parent_id: null,
    z_index: 1,
    content_version: "1",
    config: { editor: { schemaVersion: 1, metadata: {} } },
  });
  const trackId = randomUUID(),
    timelineId = randomUUID();
  request.document.nodes.push({
    id: timelineId,
    title: "原有时间线",
    node_type: "timeline",
    node_action: "resource",
    x: 0,
    y: 300,
    parent_id: null,
    z_index: 2,
    content_version: "1",
    config: {
      timeline: {
        version: 1,
        aspect_ratio: "16:9",
        fps: 25,
        tracks: [
          {
            id: trackId,
            kind: "audio",
            label: "配乐",
            visible: true,
            locked: false,
            muted: false,
          },
        ],
        clips: [
          {
            id: randomUUID(),
            track_id: trackId,
            kind: "audio",
            node_id: null,
            title: "配乐",
            asset_id: randomUUID(),
            start_ms: 0,
            duration_ms: 1000,
            source_start_ms: 0,
            source_duration_ms: 1000,
            volume: 1,
            fade_in_ms: 0,
            fade_out_ms: 0,
            text: "",
          },
        ],
        subtitle_style: { font_size: 32, color: "#ffffff", position: "bottom" },
        snapping: true,
      },
    },
  });
  const initial = await computeCandidate("initialize", request);
  const legacy = new Y.Doc();
  Y.applyUpdate(legacy, Buffer.from(initial.state, "base64"));
  const before = readCanvasDocument(legacy);
  const after = structuredClone(before);
  delete after.graph.nodes.find((node) => node.id === timelineId).native.config
    .timeline.clips[0].node_id;
  applyCommandCanvasChanges(legacy, before, after);
  const state = Buffer.from(Y.encodeStateAsUpdate(legacy)).toString("base64");
  legacy.destroy();
  const document = structuredClone(initial.projection);
  document.nodes[1].config.timeline.clips[0].node_id = null;
  delete document.nodes[0].config.editor.metadata;
  const projection = structuredClone(document);
  projection.nodes.push({
    id: randomUUID(),
    title: "分镜 · 雨夜",
    node_type: "text",
    node_action: "resource",
    x: 400,
    y: 0,
    parent_id: null,
    z_index: 2,
    content_version: "1",
    config: { text: "景别：全景\n对白：还来得及。" },
  });
  const appended = await computeCandidate("commands", {
    ...request,
    state,
    document,
    projection,
    updateId: randomUUID(),
  });
  assert.equal(appended.projection.nodes.length, 3);
  assert.deepEqual(
    appended.projection.nodes.find((node) => node.id === timelineId),
    document.nodes[1],
  );
  assert.deepEqual(
    appended.projection.nodes.find((node) => node.id === videoId),
    document.nodes[0],
  );
});
