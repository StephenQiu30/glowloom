import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("@/api/media", () => ({ getMediaPreview: mockFn() }));

jest.doMock("@/api/subjects", () => ({ getSubjectVersion: mockFn() }));

const { getSubjectVersion } =
  require("@/api/subjects") as typeof import("@/api/subjects");
const { setSubjectConfig } =
  require("@/components/canvas-editor/subject/subject-node-state.ts") as typeof import("@/components/canvas-editor/subject/subject-node-state.ts");
const { getMediaPreview } =
  require("@/api/media") as typeof import("@/api/media");
const { createCanvasDomainConnector } =
  require("@/components/canvas/lib/canvas-domain-connection") as typeof import("@/components/canvas/lib/canvas-domain-connection");
const { createCanvasNode } =
  require("@/components/canvas-editor/lib/canvas-node-factory.ts") as typeof import("@/components/canvas-editor/lib/canvas-node-factory.ts");

afterEach(() => {
  resetTestMocks();
});

function fixture() {
  const projectID = crypto.randomUUID();
  const scopeID = crypto.randomUUID();
  const source = createCanvasNode("image", { x: 0, y: 0 });
  const target = createCanvasNode("timeline", { x: 500, y: 0 });
  const asset: API.AssetSummary = {
    id: crypto.randomUUID(),
    project_id: projectID,
    revision: 1,
    kind: "image",
  };
  source.serviceData = {
    id: source.id,
    node_type: "image",
    node_action: "resource",
    ref_id: asset.id,
    config: {},
  };
  let graph: CanvasEditorState = {
    nodes: [source, target],
    connections: [],
    viewport: { x: 0, y: 0, k: 1 },
    backgroundMode: "dots",
    showImageInfo: false,
  };
  let epoch = "epoch-one";
  let writable = true;
  let connectionReady = true;
  const change = mockFn((next: CanvasEditorState) => {
    graph = next;
  });
  const waitForSaved = mockFn(async () => ({
    nodes: graph.nodes.map((node) => ({ id: node.id })),
    edges: graph.connections.map((edge) => ({ id: edge.id })),
  }));
  // A controlled coordinator seam; real transport/ACK behavior is covered by the live-session suite.
  const client = {
    getSnapshot: () => ({ document: graph, writable }),
    getDocumentEpoch: () => epoch,
    canAcceptConnectionGraph: () => writable && connectionReady,
    media: { connectionNode: (node: CanvasNodeData) => node },
    change,
    waitForSaved,
  } as unknown as CanvasYjsLiveSession;
  const connector = createCanvasDomainConnector(client, projectID, scopeID);
  const request = { sourceNodeIds: [source.id], targetNodeId: target.id };
  mockedFunction(getMediaPreview).mockResolvedValue({ asset });
  return {
    connector,
    client,
    scopeID,
    request,
    source,
    target,
    asset,
    change,
    waitForSaved,
    graph: () => graph,
    setGraph: (value: CanvasEditorState) => {
      graph = value;
    },
    setEpoch: () => {
      epoch = "epoch-two";
    },
    markUnknown: () => {
      connectionReady = false;
    },
    revoke: () => {
      writable = false;
    },
  };
}

it("publishes one clip-and-relation graph only after all metadata is resolved and verifies saved identities", async () => {
  const f = fixture();
  expect(await f.connector.connect(f.request)).toBe(f.target.id);
  expect(f.change).toHaveBeenCalledTimes(1);
  expect(f.waitForSaved).toHaveBeenCalledTimes(1);
  expect(f.graph().connections).toHaveLength(1);
  expect(f.graph().nodes[1].serviceData?.config?.timeline?.clips).toHaveLength(
    1,
  );
});

it.each(["source", "target", "epoch", "permission", "dispose"])(
  "rejects %s changes during metadata lookup without publishing a prefix",
  async (kind) => {
    const f = fixture();
    mockedFunction(getMediaPreview).mockImplementationOnce(async () => {
      if (kind === "source")
        f.setGraph({
          ...f.graph(),
          nodes: f.graph().nodes.filter((node) => node.id !== f.source.id),
        });
      if (kind === "target")
        f.setGraph({
          ...f.graph(),
          nodes: f.graph().nodes.filter((node) => node.id !== f.target.id),
        });
      if (kind === "epoch") f.setEpoch();
      if (kind === "permission") f.revoke();
      if (kind === "dispose") f.connector.dispose();
      return { asset: f.asset };
    });
    await expect(f.connector.connect(f.request)).rejects.toThrow();
    expect(f.change).not.toHaveBeenCalled();
  },
);

it("preserves unrelated edits made while metadata is loading", async () => {
  const f = fixture();
  const unrelated = createCanvasNode("text", { x: 900, y: 0 });
  mockedFunction(getMediaPreview).mockImplementationOnce(async () => {
    f.setGraph({ ...f.graph(), nodes: [...f.graph().nodes, unrelated] });
    return { asset: f.asset };
  });
  await f.connector.connect(f.request);
  expect(f.graph().nodes.find((node) => node.id === unrelated.id)).toEqual(
    unrelated,
  );
});

it("does not report success when saved readback omits the created relation", async () => {
  const f = fixture();
  f.waitForSaved.mockResolvedValue({ nodes: [{ id: f.target.id }], edges: [] });
  await expect(f.connector.connect(f.request)).rejects.toThrow("尚未确认");
  expect(f.change).toHaveBeenCalledTimes(1);
});

it("never resubmits a new graph when save confirmation fails", async () => {
  const f = fixture();
  f.waitForSaved.mockRejectedValue(new Error("原提交结果未确认"));
  await expect(f.connector.connect(f.request)).rejects.toThrow(
    "原提交结果未确认",
  );
  expect(f.change).toHaveBeenCalledTimes(1);
});

it("does not create another target while the first connection receipt is unknown", async () => {
  const f = fixture();
  f.waitForSaved.mockImplementationOnce(async () => {
    f.markUnknown();
    throw new Error("保存结果尚未确认");
  });
  await expect(f.connector.connect(f.request)).rejects.toThrow(
    "保存结果尚未确认",
  );
  const nextTarget = createCanvasNode("timeline", { x: 800, y: 0 });
  await expect(
    f.connector.connect({
      sourceNodeIds: [f.source.id],
      newTarget: nextTarget,
    }),
  ).rejects.toThrow();
  expect(f.change).toHaveBeenCalledTimes(1);
  expect(f.graph().nodes.some((node) => node.id === nextTarget.id)).toBe(false);
});

it.each(["valid", "scope", "version"])(
  "resolves a pinned subject version before attaching sources: %s",
  async (kind) => {
    const f = fixture();
    const subject: UnifiedSubject = {
      id: crypto.randomUUID(),
      version_id: crypto.randomUUID(),
      owner_scope_id: f.scopeID,
      revision: 7,
      name: "Pinned",
      description: "preserve",
      favorite: false,
      created_at: "2026-10-29T00:00:00Z",
      updated_at: "2026-10-29T00:00:00Z",
      primary: {
        binding_id: crypto.randomUUID(),
        asset_id: crypto.randomUUID(),
        asset_revision: 1,
        kind: "image",
        mime_type: "image/png",
        file_name: "main.png",
      },
      references: [],
    };
    const target = setSubjectConfig(
      createCanvasNode("subject", { x: 500, y: 0 }),
      { version: 1, subject_id: subject.id, version_id: subject.version_id },
    );
    f.setGraph({ ...f.graph(), nodes: [f.source, target] });
    mockedFunction(getSubjectVersion).mockResolvedValue({
      ...subject,
      ...(kind === "scope"
        ? { owner_scope_id: crypto.randomUUID() }
        : kind === "version"
          ? { version_id: crypto.randomUUID() }
          : {}),
    });
    const operation = f.connector.connect({
      sourceNodeIds: [f.source.id],
      targetNodeId: target.id,
    });
    if (kind === "valid") {
      await expect(operation).resolves.toBe(target.id);
      const local = f.graph().nodes.find((n) => n.id === target.id)?.serviceData
        ?.config?.subject?.local;
      expect(local?.primary?.binding_id).toBe(subject.primary.binding_id);
      expect(local?.references?.[0].source_node_id).toBe(f.source.id);
    } else {
      await expect(operation).rejects.toThrow();
      expect(f.change).not.toHaveBeenCalled();
    }
    expect(getSubjectVersion).toHaveBeenCalledWith(
      { id: subject.id, version: subject.version_id },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  },
);

it("freezes the intended source set during asynchronous resolution", async () => {
  const f = fixture();
  mockedFunction(getMediaPreview).mockImplementationOnce(async () => {
    f.request.sourceNodeIds.length = 0;
    return { asset: f.asset };
  });
  await expect(f.connector.connect(f.request)).resolves.toBe(f.target.id);
  expect(f.graph().connections).toHaveLength(1);
});
