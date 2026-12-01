import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const api = (() => ({ operation: mockFn(), media: mockFn() }))();

jest.doMock("@/api/operations", () => ({ getOperation: api.operation }));

jest.doMock("@/api/media", () => ({ getMediaPreview: api.media }));

const { createCanvasAssistantAdoption } =
  require("@/components/canvas/assistant/canvas-assistant-adoption") as typeof import("@/components/canvas/assistant/canvas-assistant-adoption");
const { CanvasYjsLiveSession } =
  require("@/components/canvas/yjs-live-session") as typeof import("@/components/canvas/yjs-live-session");
const { getRequestContext } =
  require("@/lib/request") as typeof import("@/lib/request");

const project = "e4647966-7348-4a34-a677-bcb46cc23403",
  operation = "e4647966-7348-4a34-a677-bcb46cc23404",
  output = "e4647966-7348-4a34-a677-bcb46cc23405";
function client() {
  let graph: CanvasEditorState = {
    nodes: [],
    connections: [],
    viewport: { x: 0, y: 0, k: 1 },
    backgroundMode: "dots",
    showImageInfo: false,
  };
  let epoch = "epoch-1";
  const listeners = new Set<() => void>();
  const port = {
    beginResultRead: CanvasYjsLiveSession.prototype.beginResultRead,
    requestContext: getRequestContext(),
    getSnapshot: () => ({ document: graph, writable: true, migration: false }),
    getDocumentEpoch: () => epoch,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    canAccept: mockFn(() => true),
    change: mockFn((next: CanvasEditorState) => {
      graph = next;
    }),
    waitForSaved: mockFn(async (check?: () => void) => {
      check?.();
      return {};
    }),
  };
  return {
    port: port as unknown as InstanceType<typeof CanvasYjsLiveSession>,
    mocks: port,
    graph: () => graph,
    epoch: (value: string) => {
      epoch = value;
      listeners.forEach((listener) => listener());
    },
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  api.operation.mockResolvedValue({
    id: operation,
    project_id: project,
    status: "completed",
    capability: "text.generate",
    outputs: [
      {
        id: output,
        kind: "json",
        moderation_status: "passed",
        text: "Verified text",
      },
    ],
  });
});
describe("assistant adoption preserves save and epoch ownership", () => {
  it("adopts reviewed text into one new node and waits for persistence", async () => {
    const c = client(),
      adopt = createCanvasAssistantAdoption(c.port, project);
    await adopt.adoptText(operation, output);
    expect(c.graph().nodes).toHaveLength(1);
    expect(c.graph().nodes[0]?.metadata?.content).toBe("Verified text");
    expect(c.mocks.waitForSaved).toHaveBeenCalledTimes(1);
  });
  it("keeps one node when an unknown save is retried", async () => {
    const c = client(),
      adopt = createCanvasAssistantAdoption(c.port, project);
    c.mocks.waitForSaved.mockRejectedValueOnce(new Error("unknown"));
    await expect(adopt.adoptText(operation, output)).rejects.toThrow("unknown");
    const id = c.graph().nodes[0]?.id;
    await adopt.adoptText(operation, output);
    expect(c.graph().nodes).toHaveLength(1);
    expect(c.graph().nodes[0]?.id).toBe(id);
    expect(api.operation).toHaveBeenCalledTimes(1);
    expect(c.mocks.change).toHaveBeenCalledTimes(1);
  });
  it("rejects an old asynchronous result after epoch restoration", async () => {
    const c = client(),
      adopt = createCanvasAssistantAdoption(c.port, project);
    let resolve: (value: unknown) => void = () => {};
    api.operation.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const pending = adopt.adoptText(operation, output);
    c.epoch("epoch-2");
    resolve({
      id: operation,
      project_id: project,
      status: "completed",
      capability: "text.generate",
      outputs: [
        {
          id: output,
          kind: "json",
          moderation_status: "passed",
          text: "Old response",
        },
      ],
    });
    await expect(pending).rejects.toThrow("画布已变化");
    expect(c.mocks.change).not.toHaveBeenCalled();
  });
  it("revalidates media project and fixed version before inserting", async () => {
    const c = client(),
      adopt = createCanvasAssistantAdoption(c.port, project);
    api.media.mockResolvedValue({
      asset: { id: output, project_id: operation, kind: "image", revision: 3 },
      url: "https://example.invalid/asset.png",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    await expect(adopt.adoptMedia(output, "image")).rejects.toThrow();
    expect(c.graph().nodes).toHaveLength(0);
    api.media.mockResolvedValue({
      asset: {
        id: output,
        project_id: project,
        kind: "image",
        revision: 3,
        width: 1024,
        height: 1024,
      },
      url: "https://example.invalid/asset.png",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    await adopt.adoptMedia(output, "image");
    expect(c.graph().nodes[0]?.documentData?.fileReferences?.[0]?.version).toBe(
      "3",
    );
  });
  it("aborts an in-flight media receipt when the canvas changes epoch", async () => {
    const c = client();
    const pending = Promise.withResolvers<API.Preview>();
    api.media.mockReturnValueOnce(pending.promise);
    const adoption = createCanvasAssistantAdoption(c.port, project);
    const result = adoption.adoptMedia(output, "image");
    c.epoch("epoch-2");
    expect(api.media.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    pending.resolve({
      asset: { id: output, project_id: project, kind: "image", revision: 1 },
      url: "https://example.invalid/asset.png",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    await expect(result).rejects.toThrow("画布已变化");
    expect(c.mocks.change).not.toHaveBeenCalled();
  });
});
