import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import { afterEach, describe, expect, it, jest } from "@jest/globals";

import {
  retryAssertion,
  resetTestMocks,
  mockFn,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

const upload = (() => mockFn())();

jest.doMock("@/api/media", () => ({ uploadMediaAsset: upload }));

jest.doMock("@/components/media/library", () => ({
  validateUpload: () => undefined,
}));

import type { CanvasMediaReceipt } from "@/components/canvas/publish-media";
const { publishCanvasMedia, CanvasMediaUploads } =
  require("@/components/canvas/publish-media") as typeof import("@/components/canvas/publish-media");
const { serviceGraph } =
  require("@/components/canvas/service-graph") as typeof import("@/components/canvas/service-graph");

afterEach(() => {
  restoreGlobals();
  resetTestMocks();
});

function derivedImages() {
  const project = "766d1bcc-b2ef-4ab5-b449-dd02d72057e2";
  const assets = [
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  ].map((id) => ({ id, project_id: project, kind: "image", revision: 2 }));
  const state: CanvasEditorState = {
    nodes: ["a", "b"].map((id) => ({
      id,
      type: "image",
      title: id,
      position: { x: 0, y: 0 },
      width: 10,
      height: 10,
      metadata: { content: "data:image/png;base64,aGVsbG8=" },
    })),
    connections: [],
    backgroundMode: "dots",
    showImageInfo: false,
    viewport: { x: 0, y: 0, k: 1 },
  };
  stubGlobal(
    "fetch",
    mockFn().mockResolvedValue({
      blob: async () => new Blob(["test"], { type: "image/png" }),
    }),
  );
  const receipts = new Map<string, CanvasMediaReceipt>();
  return { project, assets, state, receipts };
}

it("部分上传失败及图提交重试复用原请求身份和成功素材", async () => {
  const { state, project, assets, receipts } = derivedImages();
  const signal = new AbortController().signal;
  upload
    .mockResolvedValueOnce({ asset: assets[0] })
    .mockRejectedValueOnce(new Error("network"));
  await expect(
    publishCanvasMedia(state.nodes, project, receipts, signal),
  ).rejects.toThrow("network");
  const retryKey = upload.mock.calls[1][3]?.headers?.["Idempotency-Key"];
  expect(retryKey).toBeTruthy();

  upload.mockResolvedValueOnce({ asset: assets[1] });
  const result = await publishCanvasMedia(
    state.nodes,
    project,
    receipts,
    signal,
  );
  expect(upload).toHaveBeenCalledTimes(3);
  expect(upload.mock.calls[2][3]?.headers?.["Idempotency-Key"]).toBe(retryKey);
  expect(result.map((n) => n.documentData?.fileReferences)).toEqual(
    assets.map(({ id }) => [
      { referenceKey: id, fileId: id, version: "2", purpose: "CONTENT" },
    ]),
  );
  expect(
    await publishCanvasMedia(state.nodes, project, receipts, signal),
  ).toEqual(result);
  expect(upload).toHaveBeenCalledTimes(3);
});

it("拒绝跨项目回执，取消后的迟到成功仅保留回执", async () => {
  const { state, project, assets, receipts } = derivedImages();
  const single = { ...state, nodes: state.nodes.slice(0, 1) };
  upload.mockResolvedValueOnce({
    asset: { ...assets[0], project_id: "other" },
  });
  await expect(
    publishCanvasMedia(
      single.nodes,
      project,
      receipts,
      new AbortController().signal,
    ),
  ).rejects.toThrow("素材上传回执无效");
  expect(receipts.get("a")?.asset).toBeUndefined();
  const abort = new AbortController();
  upload.mockImplementationOnce(async () => {
    abort.abort();
    return { asset: assets[0] };
  });
  await expect(
    publishCanvasMedia(single.nodes, project, receipts, abort.signal),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(receipts.get("a")?.asset?.id).toBe(assets[0].id);
  expect(receipts.has("b")).toBe(false);
  expect(state.nodes.every((node) => node.documentData === undefined)).toBe(
    true,
  );
});
describe("画布本地素材发布", () => {
  it("uploads a derived replacement despite the old file reference, preserving the binding key and upload receipt", async () => {
    const project = "22222222-2222-4222-8222-222222222222",
      canvas = "11111111-1111-4111-8111-111111111111";
    const state = serviceGraph(
      {
        id: canvas,
        project_id: project,
        revision: "1",
        schema_version: 1,
        operation_version: 1,
        permissions: { read: true, write: true },
        nodes: [
          {
            id: canvas,
            node_type: "image",
            node_action: "resource",
            title: "素材",
            x: 0,
            y: 0,
            width: 320,
            height: 240,
            config: {},
            media_ref: { asset_id: project },
            content_version: "1",
          },
        ],
        edges: [],
      },
      canvas,
      project,
    );
    state.nodes[0].metadata!.content = "blob:derived-image";
    const fetch = mockFn().mockResolvedValue({
      blob: async () => new Blob(["test"], { type: "image/png" }),
    });
    stubGlobal("fetch", fetch);
    upload.mockResolvedValue({
      asset: { id: canvas, project_id: project, kind: "image", revision: 2 },
    });
    const receipts = new Map();
    const signal = new AbortController().signal;
    const result = await publishCanvasMedia(
      state.nodes,
      project,
      receipts,
      signal,
    );
    expect(result[0].documentData!.fileReferences).toEqual([
      {
        referenceKey: project,
        fileId: canvas,
        version: "2",
        purpose: "CONTENT",
      },
    ]);
    await publishCanvasMedia(state.nodes, project, receipts, signal);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it("旧上传迟到不能清除同一节点的新上传或覆盖新素材", async () => {
  const { state, project, assets } = derivedImages();
  const first = Promise.withResolvers<{ asset: API.AssetSummary }>(),
    second = Promise.withResolvers<{ asset: API.AssetSummary }>();
  upload.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  let draft = { ...state, nodes: [state.nodes[0]] };
  const retry = mockFn();
  const queue = new CanvasMediaUploads(
    () => project,
    (apply) => {
      draft = apply(draft);
    },
    retry,
  );
  queue.sync(draft, true);
  await retryAssertion(() => expect(upload).toHaveBeenCalledTimes(1));
  draft = {
    ...draft,
    nodes: [{ ...state.nodes[0], metadata: { content: "blob:replacement" } }],
  };
  queue.sync(draft, true);
  await retryAssertion(() => expect(upload).toHaveBeenCalledTimes(2));
  first.resolve({ asset: assets[0] });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(queue.pending).toBe(1);
  expect(retry).not.toHaveBeenCalled();
  expect(draft.nodes[0].documentData).toBeUndefined();
  second.resolve({ asset: assets[1] });
  await retryAssertion(() => expect(queue.pending).toBe(0));
  expect(
    queue.connectionNode(draft.nodes[0]).documentData?.fileReferences?.[0]
      .fileId,
  ).toBe(assets[1].id);
  expect(retry).toHaveBeenCalledTimes(1);
  queue.dispose();
});
