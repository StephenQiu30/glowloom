import { createElement, type ImgHTMLAttributes } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";

import { afterEach, expect, it, jest } from "@jest/globals";

import {
  resetTestMocks,
  mockFn,
  restoreGlobals,
  stubGlobal,
} from "../../../../test-mocks";

const api = (() => ({
  downloadMediaOriginal: mockFn(),
  uploadMediaAsset: mockFn(),
  getMediaPreview: mockFn(),
}))();

jest.doMock("@/api/media", () => api);

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => null,
}));

jest.doMock("next/image", () => ({
  __esModule: true,
  default: ({
    unoptimized: _unoptimized,
    ...props
  }: ImgHTMLAttributes<HTMLImageElement> & { unoptimized?: boolean }) => {
    void _unoptimized;
    return createElement("img", props);
  },
}));

const { render } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const {
  activeDirectorScene,
  createDirectorDocument,
  validateDirectorDocument,
} =
  require("@/components/canvas-editor/director/director-workspaces.ts") as typeof import("@/components/canvas-editor/director/director-workspaces.ts");
const { getRequestContext, setCreationScope, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
import { bindDirectorOutput } from "@/components/canvas-editor/director/director-output";
const { DirectorVideoDialog } =
  require("@/components/canvas-editor/director/director-video-dialog.tsx") as typeof import("@/components/canvas-editor/director/director-video-dialog.tsx");
const { DirectorCapture, DirectorGallery } =
  require("@/components/canvas-editor/director/director-capture.tsx") as typeof import("@/components/canvas-editor/director/director-capture.tsx");
import type { Director } from "@/components/canvas-editor/director/director-model.ts";
const { emptyDirectorConfig, newDirectorShot } =
  require("@/components/canvas-editor/director/director-model.ts") as typeof import("@/components/canvas-editor/director/director-model.ts");

afterEach(() => {
  cleanup();
  setCreationScope(null);
  resetTestMocks();
  restoreGlobals();
});
const projectID = "10000000-0000-4000-8000-000000000001",
  nodeID = "10000000-0000-4000-8000-000000000002",
  assetID = "10000000-0000-4000-8000-000000000003";
const asset = (): API.AssetSummary => ({
  id: assetID,
  project_id: projectID,
  kind: "image",
  width: 1920,
  height: 1080,
});
const output = (): Required<Omit<API.DirectorScreenshot, "kind">> => ({
  id: crypto.randomUUID(),
  asset_id: assetID,
  name: "机位拍摄",
  created_at: new Date().toISOString(),
});
function mount(withHistory = false, existing?: API.DirectorScreenshot) {
  const ExistingURL = URL;
  stubGlobal(
    "URL",
    class extends ExistingURL {
      static createObjectURL = mockFn(() => "blob:http://localhost/capture");
      static revokeObjectURL = mockFn();
    },
  );
  const baseline = emptyDirectorConfig();
  if (existing) baseline.shots[0].screenshots = [existing];
  let current: API.DirectorConfig = createDirectorDocument(baseline),
    epoch = "epoch-1";
  const client = {
    getDocumentEpoch: () => epoch,
    director: {
      read: () => null,
      change: mockFn((_id: string, next: Director) => {
        current = next;
      }),
    },
    getSnapshot: () => ({
      writable: true,
      document: {
        nodes: [{ id: nodeID, serviceData: { config: { director: current } } }],
      },
    }),
    waitForSaved: mockFn(async (check?: () => void) => {
      check?.();
      return { revision: "2" };
    }),
  };
  const capture = mockFn().mockResolvedValue(
      new Blob(["mocked-png-bytes"], { type: "image/png" }),
    ),
    onError = mockFn();
  const onCommit = mockFn((next: API.DirectorConfig) => {
    current = next as Director;
    return true;
  });
  render(
    <DirectorCapture
      client={client as unknown as CanvasYjsLiveSession}
      nodeID={nodeID}
      projectID={projectID}
      scene={baseline}
      capture={capture}
      disabled={false}
      onPause={mockFn()}
      onError={onError}
      onCommit={withHistory ? onCommit : undefined}
    />,
  );
  return {
    client,
    capture,
    onError,
    onCommit,
    getCurrent: () => current,
    setEpoch: (value: string) => {
      epoch = value;
    },
    setCurrent: (value: API.DirectorConfig) => {
      current = value;
    },
  };
}
async function shootAndReview() {
  fireEvent.click(screen.getByRole("button", { name: "拍摄" }));
  const image = await screen.findByRole("img", { name: "实际机位拍摄图片" });
  Object.defineProperty(image, "naturalWidth", {
    configurable: true,
    value: 1920,
  });
  Object.defineProperty(image, "naturalHeight", {
    configurable: true,
    value: 1080,
  });
  fireEvent.load(image);
  fireEvent.click(screen.getByRole("checkbox"));
}
it("binds only the exact authorized image and rejects duplicate, malformed or missing shot output", () => {
  const scene = emptyDirectorConfig(),
    shot = scene.active_shot_id,
    image = output();
  const next = bindDirectorOutput(scene, shot, image, asset(), projectID);
  expect(next.shots[0].screenshots).toEqual([image]);
  expect(scene.shots[0].screenshots).toBeUndefined();
  expect(() =>
    bindDirectorOutput(next, shot, image, asset(), projectID),
  ).toThrow("已存在");
  expect(() =>
    bindDirectorOutput(scene, crypto.randomUUID(), image, asset(), projectID),
  ).toThrow("不存在");
  for (const wrong of [
    { ...asset(), project_id: crypto.randomUUID() },
    { ...asset(), kind: "video" },
    { ...asset(), id: crypto.randomUUID() },
  ])
    expect(() =>
      bindDirectorOutput(scene, shot, image, wrong, projectID),
    ).toThrow("回执不匹配");
  expect(() =>
    bindDirectorOutput(
      scene,
      shot,
      { ...image, created_at: "yesterday" },
      asset(),
      projectID,
    ),
  ).toThrow("身份无效");
});
it("waits for accepted scene, requires image review, uploads once and saves durable shot identity", async () => {
  api.uploadMediaAsset.mockResolvedValue({ asset: asset() });
  const f = mount();
  fireEvent.click(screen.getByRole("button", { name: "拍摄" }));
  const image = await screen.findByRole("img", { name: "实际机位拍摄图片" });
  expect(f.client.waitForSaved).toHaveBeenCalledTimes(1);
  expect(
    (
      screen.getByRole("button", {
        name: "保存到镜头素材",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(api.uploadMediaAsset).not.toHaveBeenCalled();
  Object.defineProperty(image, "naturalWidth", {
    configurable: true,
    value: 1920,
  });
  Object.defineProperty(image, "naturalHeight", {
    configurable: true,
    value: 1080,
  });
  fireEvent.load(image);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.uploadMediaAsset.mock.calls[0][0]).toEqual({ pid: projectID });
  expect(api.uploadMediaAsset.mock.calls[0][1]).toEqual({
    local_review_confirmed: true,
  });
  expect(f.client.director.change).toHaveBeenCalledTimes(1);
  expect(
    activeDirectorScene(validateDirectorDocument(f.getCurrent())).shots[0]
      .screenshots?.[0].asset_id,
  ).toBe(assetID);
  expect(f.client.waitForSaved).toHaveBeenCalledTimes(2);
});
it("同一镜头再次拍到已有素材时沿用先前的输出身份，不产生空白历史", async () => {
  const first = output();
  const f = mount(true, first);
  api.uploadMediaAsset.mockResolvedValue({ asset: asset() });
  await shootAndReview();
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await screen.findByText("该素材已在当前镜头中");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.onCommit).not.toHaveBeenCalled();
  expect(
    activeDirectorScene(validateDirectorDocument(f.getCurrent())).shots[0]
      .screenshots,
  ).toEqual([first]);
});

it("不同机位允许引用同一张图，同名不同图可同时保留", () => {
  const scene = emptyDirectorConfig();
  const other = newDirectorShot(scene.cameras[0].id);
  scene.shots.push(other);
  const first = output();
  const shotID = scene.active_shot_id;
  const withImage = bindDirectorOutput(
    scene,
    shotID,
    first,
    asset(),
    projectID,
  );
  const second = { ...output(), asset_id: crypto.randomUUID() };
  const two = bindDirectorOutput(
    withImage,
    shotID,
    second,
    { ...asset(), id: second.asset_id },
    projectID,
  );
  const reference = output();
  const both = bindDirectorOutput(two, other.id, reference, asset(), projectID);
  expect(both.shots.map((shot) => shot.screenshots)).toEqual([
    [first, second],
    [reference],
  ]);
});

it("reuses the original upload File and idempotency key after unknown network outcome", async () => {
  api.uploadMediaAsset
    .mockRejectedValueOnce(new Error("upload unknown"))
    .mockResolvedValueOnce({ asset: asset() });
  mount();
  await shootAndReview();
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await screen.findByText("upload unknown");
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.uploadMediaAsset).toHaveBeenCalledTimes(2);
  expect(api.uploadMediaAsset.mock.calls[0][2]).toBe(
    api.uploadMediaAsset.mock.calls[1][2],
  );
  expect(api.uploadMediaAsset.mock.calls[0][3].headers).toEqual(
    api.uploadMediaAsset.mock.calls[1][3].headers,
  );
});
it.each(["epoch", "scene"])(
  "does not publish an old capture after %s changes",
  async (kind) => {
    const f = mount();
    await shootAndReview();
    if (kind === "epoch") f.setEpoch("epoch-2");
    else {
      const edited = validateDirectorDocument(f.getCurrent());
      edited.workspaces[edited.mode].background = "#ffffff";
      f.setCurrent(edited);
    }
    fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
    await screen.findByText("场景或画布版本已变化，请重新拍摄");
    expect(api.uploadMediaAsset).not.toHaveBeenCalled();
    expect(f.client.director.change).not.toHaveBeenCalled();
  },
);

function gallery(legacyCopies = false) {
  setCreationScope("opening-space");
  const scene = emptyDirectorConfig();
  const image = output();
  scene.shots[0].screenshots = [image];
  scene.shots.push(newDirectorShot(scene.cameras[0].id));
  if (legacyCopies) {
    scene.shots[0].screenshots.push(output());
    scene.shots[1].screenshots = [output()];
    scene.cover = { shot_id: scene.shots[0].id, asset_id: assetID };
  }
  let epoch = "opening-epoch";
  let writable = true;
  let document = {
    nodes: [
      {
        id: nodeID,
        position: { x: 0, y: 0 },
        width: 300,
        serviceData: { config: { director: createDirectorDocument(scene) } },
      },
    ],
    edges: [],
  };
  const listeners = new Set<() => void>();
  const client = {
    getDocumentEpoch: () => epoch,
    getSnapshot: () => ({ writable, document }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    change: mockFn((next: typeof document) => {
      document = next;
    }),
    waitForSavedSnapshot: jest.fn<CanvasYjsLiveSession["waitForSavedSnapshot"]>(
      async () => ({ document: { revision: "2" }, graphHash: "accepted" }),
    ),
  };
  const scope = {
    context: getRequestContext(),
    client: client as unknown as CanvasYjsLiveSession,
    nodeID,
  };
  const onChange = mockFn();
  const element = (scene: Director) => (
    <DirectorGallery
      {...scope}
      scene={scene}
      projectID={projectID}
      disabled={false}
      onChange={onChange}
    />
  );
  let view = render(element(scene));
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "镜头素材" }));
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: `选择 ${image.name}` }));
  return {
    client,
    open,
    onChange,
    reopenWorkspace: () => {
      view.unmount();
      view = render(element(scene));
    },
    rerenderShot: (index: number) =>
      view.rerender(
        element({ ...scene, active_shot_id: scene.shots[index].id }),
      ),
    removeAddedNode: () => {
      document = { ...document, nodes: document.nodes.slice(0, 1) };
      for (const listener of [...listeners]) listener();
    },
    removeShotAsset: () => {
      const changed = structuredClone(scene);
      delete changed.shots[0].screenshots;
      document.nodes[0].serviceData.config.director =
        createDirectorDocument(changed);
      for (const listener of [...listeners]) listener();
    },
    switchShot: (index: number, rerender = true) => {
      const selected = { ...scene, active_shot_id: scene.shots[index].id };
      document.nodes[0].serviceData.config.director =
        createDirectorDocument(selected);
      for (const listener of [...listeners]) listener();
      if (rerender) view.rerender(element(selected));
    },
    setEpoch: () => {
      epoch = "restored-epoch";
      for (const listener of [...listeners]) listener();
    },
    setReadOnly: () => {
      writable = false;
      for (const listener of [...listeners]) listener();
    },
  };
}

const previewGrant = () => ({
  asset: { ...asset(), revision: 2 },
  url: "https://storage.example.test/image.png?signed=test",
  expires_at: "2099-01-01T00:00:00Z",
});

it("历史重复素材只占一个选择项，封面和移除操作只作用于当前镜头", () => {
  const { onChange, switchShot, open } = gallery(true);
  expect(
    screen.getByRole("checkbox", { name: "全选" }).getAttribute("aria-checked"),
  ).toBe("true");
  const cover = () =>
    screen
      .getByRole("button", { name: "设为封面 机位拍摄" })
      .getAttribute("aria-pressed");
  expect(cover()).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "移除素材 机位拍摄" }));
  const next = onChange.mock.calls[0][0] as Director;
  expect(next.shots[0].screenshots).toHaveLength(0);
  expect(next.shots[1].screenshots).toHaveLength(1);
  expect(next.cover).toBeUndefined();
  act(() => switchShot(1));
  open();
  expect(cover()).toBe("false");
});

it.each(["关闭弹窗", "切换空间"])("%s 即取消镜头原件下载", async (reason) => {
  const result = Promise.withResolvers<Blob>();
  api.downloadMediaOriginal.mockReturnValue(result.promise);
  const { open } = gallery();
  fireEvent.click(screen.getByRole("button", { name: "下载" }));
  const signal = api.downloadMediaOriginal.mock.calls[0][1].signal;

  if (reason === "关闭弹窗")
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  else act(() => setCreationScope("new-space"));

  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  const click = jest.spyOn(HTMLAnchorElement.prototype, "click");
  try {
    await act(async () => result.resolve(new Blob(["original"])));
    expect(click).not.toHaveBeenCalled();
  } finally {
    click.mockRestore();
  }
  if (reason === "切换空间") {
    open();
    expect(screen.queryByRole("dialog")).toBeNull();
  } else {
    open();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "下载" }).disabled,
    ).toBe(false);
  }
});

it("画布换代会取消添加核验，旧回执不得添加画布节点", async () => {
  const result = Promise.withResolvers<ReturnType<typeof previewGrant>>();
  api.getMediaPreview.mockReturnValue(result.promise);
  const { client, setEpoch } = gallery();
  fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  const signal = api.getMediaPreview.mock.calls[0][1].signal;
  act(setEpoch);
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => result.resolve(previewGrant()));
  expect(client.change).not.toHaveBeenCalled();
});

it("同代次切换镜头会在界面重绘前取消原件下载", async () => {
  const result = Promise.withResolvers<Blob>();
  api.downloadMediaOriginal.mockReturnValue(result.promise);
  const { switchShot } = gallery();
  fireEvent.click(screen.getByRole("button", { name: "下载" }));
  const signal = api.downloadMediaOriginal.mock.calls[0][1].signal;
  act(() => {
    switchShot(1, false);
    expect(signal.aborted).toBe(true);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => result.resolve(new Blob(["late original"])));
});

it("仅界面切换镜头时取消旧弹窗，切回不恢复已取消状态", () => {
  const { open, rerenderShot } = gallery();
  act(() => rerenderShot(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => rerenderShot(0));
  expect(screen.queryByRole("dialog")).toBeNull();
  open();
  expect(screen.queryByRole("dialog")).not.toBeNull();
});

it("写权失效只取消添加，镜头素材仍可下载", async () => {
  const result = Promise.withResolvers<ReturnType<typeof previewGrant>>();
  api.getMediaPreview.mockReturnValue(result.promise);
  const { client, setReadOnly } = gallery();
  fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  const signal = api.getMediaPreview.mock.calls[0][1].signal;
  act(setReadOnly);
  expect(signal.aborted).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "下载" }).disabled,
  ).toBe(false);
  await act(async () => result.resolve(previewGrant()));
  expect(client.change).not.toHaveBeenCalled();
});

it("界面重绘前已从镜头移除的素材不能重新绑定或添加", () => {
  const { onChange, removeShotAsset } = gallery();
  act(removeShotAsset);
  fireEvent.click(screen.getByRole("button", { name: "设为封面 机位拍摄" }));
  fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  expect(onChange).not.toHaveBeenCalled();
  expect(api.getMediaPreview).not.toHaveBeenCalled();
});

it("镜头添加拒绝已到期的项目预览回执", async () => {
  api.getMediaPreview.mockResolvedValue({
    ...previewGrant(),
    expires_at: "2000-01-01T00:00:00Z",
  });
  const { client } = gallery();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "添加到画布" })
      .disabled,
  ).toBe(false);
  expect(client.change).not.toHaveBeenCalled();
});

it.each(["重开", "切换镜头后重开", "重新进入导演台"])(
  "%s 重试沿用已添加的节点",
  async (reopen) => {
    api.getMediaPreview.mockResolvedValue(previewGrant());
    const { client, open, switchShot, reopenWorkspace } = gallery();
    const saved = { document: { revision: "2" }, graphHash: "accepted" };
    const first = Promise.withResolvers<typeof saved>();
    client.waitForSavedSnapshot.mockReturnValueOnce(first.promise);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
    });
    const [, signal, matches] = client.waitForSavedSnapshot.mock.calls[0];
    const accepted = client.getSnapshot().document.nodes.map((node) => node.id);
    expect(accepted).toHaveLength(2);
    expect(matches?.({ nodes: [] })).toBe(false);
    const dto = {
      id: accepted[1],
      node_type: "image",
      media_ref: { asset_id: assetID },
      config: {
        editor: {
          files: [{ purpose: "CONTENT", fileId: assetID, version: "2" }],
        },
      },
    };
    expect(
      matches?.({ nodes: [{ ...dto, media_ref: { asset_id: projectID } }] }),
    ).toBe(false);
    expect(
      matches?.({
        nodes: [
          {
            ...dto,
            config: {
              editor: {
                files: [{ purpose: "CONTENT", fileId: assetID, version: "3" }],
              },
            },
          },
        ],
      }),
    ).toBe(false);
    expect(
      matches?.({
        nodes: [
          {
            ...dto,
            config: {
              editor: {
                files: [
                  { purpose: "CONTENT", fileId: assetID, version: "3" },
                  ...dto.config.editor.files,
                ],
              },
            },
          },
        ],
      }),
    ).toBe(false);
    expect(matches?.({ nodes: [dto] })).toBe(true);
    if (reopen === "重开")
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    else if (reopen === "切换镜头后重开") {
      act(() => switchShot(1));
      act(() => switchShot(0));
    } else reopenWorkspace();
    expect(signal?.aborted).toBe(true);
    const newer = previewGrant();
    api.getMediaPreview.mockResolvedValue({
      ...newer,
      asset: { ...newer.asset, revision: 3 },
    });
    open();
    if (reopen !== "重开")
      fireEvent.click(screen.getByRole("checkbox", { name: "选择 机位拍摄" }));
    const second = Promise.withResolvers<typeof saved>();
    client.waitForSavedSnapshot.mockReturnValueOnce(second.promise);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
    });
    expect(client.waitForSavedSnapshot).toHaveBeenCalledTimes(2);
    expect(
      client.waitForSavedSnapshot.mock.calls[1][2]?.({ nodes: [dto] }),
    ).toBe(true);
    await act(async () => first.resolve(saved));
    expect(
      screen
        .getByRole("checkbox", { name: "选择 机位拍摄" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await act(async () => second.resolve(saved));
    expect(await screen.findByText("已添加 1 项素材到画布")).toBeTruthy();
    expect(client.change).toHaveBeenCalledTimes(1);
    expect(client.getSnapshot().document.nodes.map((node) => node.id)).toEqual(
      accepted,
    );
    expect(
      screen
        .getByRole("checkbox", { name: "选择 机位拍摄" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  },
);
it("已确认节点删除后可以有意再次添加当前版本", async () => {
  api.getMediaPreview.mockResolvedValue(previewGrant());
  const { client, removeAddedNode } = gallery();
  const add = () =>
    fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  await act(async () => add());
  const firstID = client.getSnapshot().document.nodes[1].id;
  act(removeAddedNode);
  const newer = previewGrant();
  api.getMediaPreview.mockResolvedValue({
    ...newer,
    asset: { ...newer.asset, revision: 3 },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "选择 机位拍摄" }));
  await act(async () => add());
  expect(client.change).toHaveBeenCalledTimes(2);
  expect(client.getSnapshot().document.nodes[1].id).not.toBe(firstID);
});

it("rejects a foreign upload result without binding it to the scene", async () => {
  api.uploadMediaAsset.mockResolvedValue({
    asset: { ...asset(), project_id: crypto.randomUUID() },
  });
  const f = mount();
  await shootAndReview();
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await screen.findByText("图片上传回执不匹配");
  expect(f.client.director.change).not.toHaveBeenCalled();
});

it("routes output through workspace history and preserves upload receipt on rejected commit", async () => {
  api.uploadMediaAsset.mockResolvedValue({ asset: asset() });
  const f = mount(true);
  f.onCommit.mockReturnValueOnce(false);
  await shootAndReview();
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await screen.findByText("镜头素材未写入场景，请处理恢复稿");
  expect(f.client.director.change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.uploadMediaAsset).toHaveBeenCalledTimes(1);
  expect(f.onCommit).toHaveBeenCalledTimes(2);
  expect(f.onCommit.mock.calls[1][0]).toEqual(f.onCommit.mock.calls[0][0]);
  expect(f.client.director.change).not.toHaveBeenCalled();
});

it.each([
  ["镜头 2.webm", "video/mp4", "镜头 2.mp4"],
  ["镜头 2.WEBM", "video/webm; codecs=vp9", "镜头 2.webm"],
  ["机位图片", "image/png", "机位图片.png"],
  ["分镜.版本2.webm", "video/mp4", "分镜.版本2.mp4"],
  ["镜头 2.webm", "application/octet-stream", "镜头 2.webm"],
])(
  "downloads %s using actual %s without renaming the saved shot",
  async (name, mime, expected) => {
    const ExistingURL = URL;
    stubGlobal(
      "URL",
      class extends ExistingURL {
        static createObjectURL = mockFn(() => "blob:http://localhost/output");
        static revokeObjectURL = mockFn();
      },
    );
    const scene = emptyDirectorConfig();
    scene.shots[0].screenshots = [{ ...output(), name, kind: "video" }];
    const onChange = mockFn();
    api.downloadMediaOriginal.mockResolvedValue(
      new Blob(["decoded media"], { type: mime }),
    );
    const names: string[] = [];
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        names.push(this.download);
      });
    try {
      render(
        <DirectorGallery
          scene={scene}
          projectID={projectID}
          context={getRequestContext()}
          disabled={false}
          onChange={onChange}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "镜头素材" }));
      fireEvent.click(screen.getByRole("checkbox", { name: `选择 ${name}` }));
      fireEvent.click(screen.getByRole("button", { name: "下载" }));
      await waitFor(() => expect(names).toEqual([expected]));
      expect(scene.shots[0].screenshots[0].name).toBe(name);
      expect(onChange).not.toHaveBeenCalled();
      expect(api.downloadMediaOriginal).toHaveBeenCalledWith(
        { pid: projectID, asset_id: assetID },
        expect.objectContaining({ responseType: "blob" }),
      );
    } finally {
      click.mockRestore();
    }
  },
);

async function reviewVideo() {
  const f = mount();
  const scene = { ...emptyDirectorConfig(), mode: "dynamic" as const };
  f.setCurrent(createDirectorDocument(scene));
  api.uploadMediaAsset.mockResolvedValue({
    asset: { ...asset(), kind: "video" },
  });
  render(
    <DirectorVideoDialog
      client={f.client as unknown as CanvasYjsLiveSession}
      nodeID={nodeID}
      projectID={projectID}
      scene={scene}
      exporter={async () => new Blob(["webm"], { type: "video/webm" })}
      disabled={false}
      onBusy={mockFn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "导出视频" }));
  fireEvent.click(screen.getByRole("button", { name: "开始导出" }));
  const check = await screen.findByRole("checkbox", {
    name: "已查看视频并确认保存",
  });
  fireEvent.loadedData(screen.getByRole("dialog").querySelector("video")!);
  fireEvent.click(check);
  return f;
}

it("保存超时后保留视频预览，用原文件和请求标识重试一次", async () => {
  const f = await reviewVideo();
  const video = screen.getByRole("dialog").querySelector("video");
  api.uploadMediaAsset.mockRejectedValueOnce(
    new RequestError("request_unconfirmed"),
  );
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  save();
  await screen.findByText("保存结果未确认，预览已保留，请重试保存");
  expect(screen.getByRole("dialog").querySelector("video")).toBe(video);
  expect(f.client.director.change).not.toHaveBeenCalled();
  save();
  await screen.findByText("视频已保存到镜头素材");
  const [first, retry] = api.uploadMediaAsset.mock.calls;
  expect(retry[2]).toBe(first[2]);
  expect(first[3].headers["Idempotency-Key"]).toBeTruthy();
  expect(retry[3].headers).toEqual(first[3].headers);
  expect(f.client.director.change).toHaveBeenCalledTimes(1);
});

it("导出视频只缺画布确认时重试不再上传或重复写入", async () => {
  const f = await reviewVideo();
  f.client.waitForSaved.mockRejectedValueOnce(new Error("画布未确认"));
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await screen.findByText("画布未确认");
  fireEvent.click(screen.getByRole("button", { name: "重新确认保存结果" }));
  await screen.findByText("视频已保存到镜头素材");
  expect(api.uploadMediaAsset).toHaveBeenCalledTimes(1);
  expect(f.client.director.change).toHaveBeenCalledTimes(1);
});

it("预演视频写入收到确认后才关闭导出弹窗和显示成功", async () => {
  const f = await reviewVideo();
  const ack = Promise.withResolvers<{ revision: string }>();
  f.client.waitForSaved.mockReturnValueOnce(ack.promise);
  fireEvent.click(screen.getByRole("button", { name: "保存到镜头素材" }));
  await waitFor(() =>
    expect(f.client.director.change).toHaveBeenCalledTimes(1),
  );
  expect(screen.getByRole("button", { name: "正在保存…" })).toBeTruthy();
  expect(screen.queryByText("视频已保存到镜头素材")).toBeNull();
  await act(async () => ack.resolve({ revision: "3" }));
  await screen.findByText("视频已保存到镜头素材");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    activeDirectorScene(validateDirectorDocument(f.getCurrent())).shots[0]
      .screenshots?.[0].kind,
  ).toBe("video");
});
