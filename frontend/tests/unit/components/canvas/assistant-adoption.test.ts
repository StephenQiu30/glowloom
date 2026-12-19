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
    getSnapshot: () => ({
      document: graph,
      writable: true,
      connected: true,
      migration: false,
    }),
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
  it("focuses once after the original save and never on a provisional or deleted node", async () => {
    const c = client(),
      onSaved = mockFn();
    const adoption = createCanvasAssistantAdoption(c.port, project, onSaved);
    const saved = Promise.withResolvers<Record<string, never>>();
    c.mocks.waitForSaved.mockReturnValueOnce(saved.promise);
    const first = adoption.adoptText(operation, output);
    const second = adoption.adoptText(operation, output);
    await Promise.resolve();
    await Promise.resolve();
    expect(onSaved).not.toHaveBeenCalled();
    saved.resolve({});
    await Promise.all([first, second]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith(c.graph().nodes[0]?.id);
    c.graph().nodes.length = 0;
    await expect(adoption.adoptText(operation, output)).rejects.toThrow(
      "节点已变化",
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(c.mocks.change).toHaveBeenCalledTimes(1);
  });
  it("refuses truncated or unreviewed text even if the earlier preview was usable", async () => {
    const c = client(),
      adoption = createCanvasAssistantAdoption(c.port, project);
    for (const patch of [
      { text_truncated: true },
      { moderation_status: "skipped", output_policy: "unreviewed_text_v1" },
    ]) {
      api.operation.mockResolvedValueOnce({
        id: operation,
        project_id: project,
        status: "completed",
        capability: "text.generate",
        outputs: [
          {
            id: output,
            kind: "json",
            text: "incomplete",
            moderation_status: "passed",
            ...patch,
          },
        ],
      });
      await expect(adoption.adoptText(operation, output)).rejects.toThrow();
    }
    expect(c.mocks.change).not.toHaveBeenCalled();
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
  it.each(["image", "video", "audio"] as const)(
    "checks persisted %s identity even when the live editor removes its preview URL",
    async (kind) => {
      const c = client();
      const saved = mockFn();
      const adoption = createCanvasAssistantAdoption(c.port, project, saved);
      api.media.mockResolvedValue({
        asset: {
          id: output,
          project_id: project,
          kind,
          revision: 7,
          width: 640,
          height: 360,
        },
        url: "https://example.invalid/temporary-preview",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });
      c.mocks.waitForSaved.mockImplementationOnce(
        async (check?: () => void) => {
          const node = c.graph().nodes[0]!;
          node.metadata = { ...node.metadata, content: "", status: "idle" };
          check?.();
          return {};
        },
      );
      await adoption.adoptMedia(output, kind);
      const node = c.graph().nodes[0]!;
      if (kind !== "audio")
        expect(node.width / node.height).toBeCloseTo(16 / 9);
      expect(saved).toHaveBeenCalledWith(node.id);
      node.metadata = {
        ...node.metadata,
        content: "https://example.invalid/renewed-preview",
      };
      await adoption.adoptMedia(output, kind);
      expect(c.mocks.change).toHaveBeenCalledTimes(1);
      const file = node.documentData!.fileReferences![0]!;
      file.version = "8";
      await expect(adoption.adoptMedia(output, kind)).rejects.toThrow(
        "节点已变化",
      );
      expect(saved).toHaveBeenCalledTimes(2);
    },
  );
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
