import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import type {
  CanvasYjsLiveSession,
  YjsView,
} from "@/components/canvas/yjs-live-session";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import {
  mockFn,
  mockedFunction,
  restoreGlobals,
  stubGlobal,
} from "../../../../test-mocks";

const mediaState = (() => ({
  media: {} as Record<
    string,
    import("@/components/canvas-editor/timeline/timeline-preview.tsx").TimelineMedia
  >,
  errors: {} as Record<string, string>,
  retry: mockFn(),
  read: mockFn(),
  preview: mockFn(),
}))();

jest.doMock("@/api/media", () => ({ getMediaPreview: mediaState.preview }));

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default: () => () => null,
}));

jest.doMock("@/components/canvas/timeline/use-timeline-media", () => ({
  useTimelineMedia: (...args: unknown[]) => {
    mediaState.read(...args);
    return {
      media: mediaState.media,
      errors: mediaState.errors,
      error: Object.values(mediaState.errors).join("；"),
      retry: mediaState.retry,
    };
  },
}));

jest.doMock("@/components/canvas-editor/timeline/timeline-preview.tsx", () => ({
  TimelinePreview: mockFn(() => null),
}));

jest.doMock(
  "@/components/canvas-editor/timeline/timeline-thumbnail.tsx",
  () => ({
    TimelineThumbnail: () => null,
  }),
);

jest.doMock("@/components/canvas-editor/timeline/timeline-export.tsx", () => ({
  TimelineExport: () => null,
}));

jest.doMock(
  "@/components/canvas-editor/timeline/timeline-aspect-select.tsx",
  () => ({
    TimelineAspectSelect: () => null,
  }),
);

jest.doMock(
  "@/components/canvas-editor/timeline/timeline-upload-dialog.tsx",
  () => ({
    TimelineUploadDialog: mockFn(() => <div data-testid="batch-upload" />),
  }),
);

const { render } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const { CanvasTimelineWorkspace } =
  require("@/components/canvas-editor/timeline/canvas-timeline-workspace.tsx") as typeof import("@/components/canvas-editor/timeline/canvas-timeline-workspace.tsx");
const { TimelinePreview } =
  require("@/components/canvas-editor/timeline/timeline-preview.tsx") as typeof import("@/components/canvas-editor/timeline/timeline-preview.tsx");
const { TimelineUploadDialog } =
  require("@/components/canvas-editor/timeline/timeline-upload-dialog.tsx") as typeof import("@/components/canvas-editor/timeline/timeline-upload-dialog.tsx");
import type { Timeline } from "@/components/canvas-editor/timeline/timeline-model.ts";
const { editTimeline, emptyTimelineConfig } =
  require("@/components/canvas-editor/timeline/timeline-model.ts") as typeof import("@/components/canvas-editor/timeline/timeline-model.ts");

beforeEach(() => {
  mediaState.media = {};
  mediaState.errors = {};
  mediaState.retry.mockReset();
  mediaState.read.mockReset();
  mediaState.preview.mockReset();
  stubGlobal("PointerEvent", MouseEvent);
  stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  jest
    .spyOn(HTMLElement.prototype, "setPointerCapture")
    .mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  restoreGlobals();
  Reflect.deleteProperty(document, "fullscreenElement");
  Reflect.deleteProperty(document, "exitFullscreen");
  Reflect.deleteProperty(HTMLElement.prototype, "requestFullscreen");
});
function setup(
  audio = false,
  emptyAudioLane = true,
  compact = false,
  canvasSources: { id: string; title: string; assetID: string }[] = [],
  drama = false,
) {
  let timeline = editTimeline(emptyTimelineConfig(), {
    type: "add",
    assets: [
      {
        asset: {
          id: crypto.randomUUID(),
          kind: audio ? "audio" : "video",
          duration_ms: 4000,
          file_name: "测试片段",
        },
      },
    ],
  });
  if (audio && emptyAudioLane)
    timeline = editTimeline(timeline, { type: "add-track", kind: "audio" });
  const nodeID = crypto.randomUUID();
  let epoch = "epoch-1";
  let view = {
    writable: true,
    migration: false,
    document: {
      nodes: [
        { id: nodeID, type: "timeline", serviceData: { config: { timeline } } },
        ...canvasSources.map(({ id, title, assetID }) => ({
          id,
          title,
          type: "video",
          serviceData: { ref_id: assetID },
        })),
      ],
      connections: [],
    },
  } as unknown as YjsView;
  const listeners = new Set<() => void>();
  const client = {
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => view,
    getDocumentEpoch: () => epoch,
    timeline: {
      read: () => null,
      historyState: () => ({ canUndo: true, canRedo: true }),
      history: mockFn(),
      change: mockFn((_id: string, next: Timeline) => {
        if (!view.writable) throw new Error("不可编辑");
        timeline = next;
        publish();
      }),
    },
  };
  function publish(writable = view.writable) {
    view = {
      ...view,
      writable,
      document: {
        ...view.document!,
        nodes: view.document!.nodes.map((n) => ({
          ...n,
          serviceData: { ...n.serviceData!, config: { timeline } },
        })),
      },
    };
    listeners.forEach((fn) => fn());
  }
  const ui = render(
    <CanvasTimelineWorkspace
      client={client as unknown as CanvasYjsLiveSession}
      nodeID={nodeID}
      canvasID="canvas"
      projectID="project"
      compact={compact}
      dramaNode={drama && compact}
      onDramaCanvas={drama && !compact ? () => {} : undefined}
      initialAssetSource={canvasSources.length ? "canvas" : "imported"}
    />,
  );
  const clip = ui.getByRole("button", { name: /测试片段，/ });
  const shell = clip.closest<HTMLElement>(".timeline-clip-shell")!;
  fireEvent.click(clip);
  return {
    ui,
    client,
    nodeID,
    clip,
    shell,
    read: () => timeline,
    replaceTimeline: (next: Timeline) => {
      timeline = next;
      publish();
    },
    setWritable: (value: boolean) => act(() => publish(value)),
    replaceEpoch: () => {
      epoch = "epoch-2";
    },
  };
}
it("filters only the timeline asset library without changing the track", () => {
  const f = setup();
  const search = f.ui.getByRole("searchbox", { name: "搜索素材" });
  const asset = () =>
    f.ui.queryByRole("button", { name: "添加 测试片段 到时间线" });

  expect(asset()).not.toBeNull();
  fireEvent.change(search, { target: { value: "missing" } });
  expect(asset()).toBeNull();
  expect(f.ui.getByText("暂无匹配素材")).toBeTruthy();
  expect(f.read().clips).toHaveLength(1);
  expect(f.client.timeline.change).not.toHaveBeenCalled();

  fireEvent.change(search, { target: { value: " 片段 " } });
  expect(asset()).not.toBeNull();
});
it("同一文件的两个分镜可分别操作，点击和拖动都保留对应分镜", async () => {
  const asset = {
    id: crypto.randomUUID(),
    project_id: "project",
    kind: "video",
    file_name: "共用.mp4",
    duration_ms: 1000,
  };
  const [first, second] = ["分镜一", "分镜二"].map((title) => ({
    id: crypto.randomUUID(),
    title,
    assetID: asset.id,
  }));
  mediaState.media[asset.id] = {
    asset,
    url: "https://media.example/shared.mp4",
  };
  mediaState.preview.mockResolvedValue({ asset });
  const f = setup(false, true, false, [first, second]);
  const menu = (title: string) =>
    f.ui.getByRole("button", { name: title + "的更多操作" });
  expect(menu(first.title).id).not.toEqual(menu(second.title).id);
  const row = (title: string) =>
    menu(title).closest<HTMLElement>(".timeline-asset-row")!;
  const lane = f.clip.closest<HTMLElement>(".timeline-lane")!;
  const data = new Map<string, string>();
  const dataTransfer = {
    files: [],
    getData: (type: string) => data.get(type) ?? "",
    setData: (type: string, value: string) => data.set(type, value),
  };
  fireEvent.dragStart(row(second.title), { dataTransfer });
  await act(async () => {
    fireEvent.drop(lane, { dataTransfer });
  });
  expect(f.read().clips.at(-1)).toMatchObject({
    node_id: second.id,
    asset_id: asset.id,
    track_id: f.read().clips[0].track_id,
  });
  expect(within(row(second.title)).getByText("已添加")).toBeTruthy();
  expect(within(row(first.title)).queryByText("已添加")).toBeNull();
  await act(async () => {
    fireEvent.click(f.ui.getByRole("button", { name: "添加 分镜一 到时间线" }));
  });
  expect(f.read().clips.at(-1)).toMatchObject({
    node_id: first.id,
    asset_id: asset.id,
  });
  expect(f.read().imported_assets.filter((id) => id === asset.id)).toHaveLength(
    1,
  );
  expect(mediaState.preview).toHaveBeenCalledTimes(2);
});
it("disables deletion after the selected clip has been removed", () => {
  const f = setup();
  const remove = f.ui.getByRole("button", { name: "删除" });
  fireEvent.click(remove);
  expect(f.read().clips).toHaveLength(0);
  expect((remove as HTMLButtonElement).disabled).toBe(true);
  f.client.timeline.change.mockClear();
  fireEvent.click(remove);
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});
it("keeps one dropped batch open through multiple completions and exposes invalid files", async () => {
  const f = setup();
  const files = [
    new File(["video"], "a.mp4", { type: "video/mp4" }),
    new File(["invalid"], "notes.txt", { type: "text/plain" }),
  ];
  fireEvent.drop(f.ui.container.querySelector(".timeline-assets")!, {
    dataTransfer: { files, getData: () => "" },
  });
  const latest = () =>
    mockedFunction(TimelineUploadDialog).mock.calls.at(-1)![0];
  expect(latest().initialFiles).toEqual(files);
  expect(latest().isCurrent?.()).toBe(true);
  for (let index = 0; index < 2; index++) {
    await act(async () =>
      latest().onUploaded(
        {
          id: crypto.randomUUID(),
          project_id: "project",
          kind: "image",
          file_name: `图片${index}.png`,
        } as API.AssetSummary,
        { signal: new AbortController().signal },
      ),
    );
    expect(f.ui.getByTestId("batch-upload")).toBeTruthy();
  }
  expect(f.read().imported_assets).toHaveLength(3);
  expect(f.read().clips).toHaveLength(1);
  act(() => latest().onClose());
  expect(f.ui.queryByTestId("batch-upload")).toBeNull();
});
it("rejects a dropped batch receipt after permission or epoch changes", async () => {
  const f = setup();
  fireEvent.drop(f.ui.container.querySelector(".timeline-assets")!, {
    dataTransfer: { files: [new File(["image"], "a.png")], getData: () => "" },
  });
  const latest = () =>
    mockedFunction(TimelineUploadDialog).mock.calls.at(-1)![0];
  const asset = {
    id: crypto.randomUUID(),
    project_id: "project",
    kind: "image",
  } as API.AssetSummary;
  f.setWritable(false);
  expect(latest().isCurrent?.()).toBe(false);
  await expect(
    latest().onUploaded(asset, { signal: new AbortController().signal }),
  ).rejects.toThrow("不可写入");
  f.setWritable(true);
  f.replaceEpoch();
  expect(latest().isCurrent?.()).toBe(false);
  await act(async () => {
    await expect(
      latest().onUploaded(asset, { signal: new AbortController().signal }),
    ).rejects.toThrow("恢复到其他版本");
  });
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});
it("routes undo from a focused timeline slider to this node and blocks read-only undo", () => {
  const f = setup();
  const slider = f.ui.getByRole("slider", { name: /右边缘裁剪/ });
  fireEvent.keyDown(slider, { key: "z", ctrlKey: true });
  expect(f.client.timeline.history).toHaveBeenCalledWith(f.nodeID, "undo");
  f.setWritable(false);
  f.client.timeline.history.mockClear();
  fireEvent.keyDown(f.clip, { key: "z", metaKey: true });
  expect(f.client.timeline.history).not.toHaveBeenCalled();
});
it("previews trim without saving and cancels on Escape, pointer cancellation and permission loss", () => {
  const f = setup();
  const initial = f.shell.style.width;
  for (const cancellation of ["Escape", "pointer", "permission"]) {
    const handle = f.ui.getByRole("slider", { name: /右边缘裁剪/ });
    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 78.6, pointerId: 1 });
    expect(f.shell.style.width).not.toBe(initial);
    expect(f.client.timeline.change).not.toHaveBeenCalled();
    if (cancellation === "Escape") fireEvent.keyDown(handle, { key: "Escape" });
    else if (cancellation === "pointer")
      fireEvent.pointerCancel(handle, { pointerId: 1 });
    else f.setWritable(false);
    expect(f.shell.style.width).toBe(initial);
    expect(f.client.timeline.change).not.toHaveBeenCalled();
  }
});
it("commits one scaled trim and refuses a gesture captured before epoch replacement", async () => {
  const f = setup();
  const root = f.clip.closest<HTMLElement>(".canvas-timeline")!;
  Object.defineProperty(root, "offsetWidth", {
    value: 600,
    configurable: true,
  });
  jest.spyOn(root, "getBoundingClientRect").mockReturnValue({
    width: 300,
  } as DOMRect);
  let handle = f.ui.getByRole("slider", { name: /右边缘裁剪/ });
  fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: 89.3, pointerId: 1 });
  fireEvent.pointerUp(handle, { clientX: 89.3, pointerId: 1 });
  expect(f.client.timeline.change).toHaveBeenCalledTimes(1);
  expect(f.read().clips[0].duration_ms).toBe(3000);
  handle = f.ui.getByRole("slider", { name: /右边缘裁剪/ });
  fireEvent.pointerDown(handle, { clientX: 100, pointerId: 2 });
  f.replaceEpoch();
  fireEvent.pointerUp(handle, { clientX: 89.3, pointerId: 2 });
  expect(f.client.timeline.change).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/画布已恢复到其他版本/)).toBeTruthy();
});
it("moves audio into the hovered audio lane using canvas-scaled pointer coordinates", () => {
  const f = setup(true);
  const root = f.clip.closest<HTMLElement>(".canvas-timeline")!;
  Object.defineProperty(root, "offsetWidth", {
    value: 600,
    configurable: true,
  });
  jest.spyOn(root, "getBoundingClientRect").mockReturnValue({
    width: 300,
  } as DOMRect);
  const lanes = Array.from(
    root.querySelectorAll<HTMLElement>('.timeline-lane[data-kind="audio"]'),
  );
  lanes.forEach((lane, index) =>
    jest.spyOn(lane, "getBoundingClientRect").mockReturnValue({
      top: 100 + index * 50,
      bottom: 132 + index * 50,
    } as DOMRect),
  );
  const destination = lanes[1].dataset.trackId;
  fireEvent.pointerDown(f.clip, { clientX: 100, clientY: 110, pointerId: 1 });
  fireEvent.pointerMove(f.clip, { clientX: 110.7, clientY: 160, pointerId: 1 });
  fireEvent.pointerUp(f.clip, { clientX: 110.7, clientY: 160, pointerId: 1 });
  expect(f.read().clips[0]).toMatchObject({
    track_id: destination,
    start_ms: 1000,
  });
  expect(f.client.timeline.change).toHaveBeenCalledTimes(1);
});

it("addresses the playhead in one-second keyboard steps within the real duration and keeps node history", () => {
  const f = setup();
  const playhead = f.ui.getByRole("slider", { name: "时间线播放头" });
  expect(playhead.getAttribute("aria-valuemin")).toBe("0");
  expect(playhead.getAttribute("aria-valuemax")).toBe("4000");
  expect(playhead.getAttribute("aria-valuenow")).toBe("0");
  fireEvent.keyDown(playhead, { key: "ArrowRight" });
  expect(playhead.getAttribute("aria-valuenow")).toBe("1000");
  expect(playhead.getAttribute("aria-valuetext")).toBe("00:01:00");
  fireEvent.keyDown(playhead, { key: "ArrowLeft", shiftKey: true });
  expect(playhead.getAttribute("aria-valuenow")).toBe("900");
  fireEvent.keyDown(playhead, { key: "ArrowRight", shiftKey: true });
  expect(playhead.getAttribute("aria-valuenow")).toBe("1000");
  fireEvent.keyDown(playhead, { key: "ArrowRight" });
  expect(playhead.getAttribute("aria-valuenow")).toBe("2000");
  fireEvent.keyDown(playhead, { key: "ArrowLeft" });
  expect(playhead.getAttribute("aria-valuenow")).toBe("1000");
  fireEvent.keyDown(playhead, { key: "End" });
  expect(playhead.getAttribute("aria-valuenow")).toBe("4000");
  fireEvent.keyDown(playhead, { key: "ArrowRight" });
  expect(playhead.getAttribute("aria-valuenow")).toBe("4000");
  fireEvent.keyDown(playhead, { key: "Home" });
  fireEvent.keyDown(playhead, { key: "ArrowLeft" });
  expect(playhead.getAttribute("aria-valuenow")).toBe("0");
  fireEvent.keyDown(playhead, { key: "z", metaKey: true });
  fireEvent.keyDown(playhead, { key: "z", ctrlKey: true, shiftKey: true });
  expect(f.client.timeline.history.mock.calls).toEqual([
    [f.nodeID, "undo"],
    [f.nodeID, "redo"],
  ]);
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});

it.each([6, 25])(
  "creates an audio lane only within the narrow boundary: %d px below",
  (offset) => {
    const f = setup(true, false);
    const root = f.clip.closest<HTMLElement>(".canvas-timeline")!;
    const original = structuredClone(f.read());
    const lanes = Array.from(
      root.querySelectorAll<HTMLElement>(".timeline-lane"),
    );
    lanes.forEach((lane, index) =>
      jest.spyOn(lane, "getBoundingClientRect").mockReturnValue({
        top: index ? 100 : 0,
        bottom: index ? 132 : 56,
      } as DOMRect),
    );
    fireEvent.pointerDown(f.clip, { clientX: 100, clientY: 110, pointerId: 1 });
    fireEvent.pointerMove(f.clip, {
      clientX: 100,
      clientY: 132 + offset,
      pointerId: 1,
    });
    fireEvent.pointerUp(f.clip, {
      clientX: 100,
      clientY: 132 + offset,
      pointerId: 1,
    });
    expect(f.ui.queryByRole("button", { name: "添加音频轨" })).toBeNull();
    if (offset === 6) {
      expect(f.client.timeline.change).toHaveBeenCalledTimes(1);
      expect(f.read().clips[0].track_id).not.toBe(original.clips[0].track_id);
      expect(f.read().clips[0].start_ms).toBe(0);
      expect(f.read().tracks).toHaveLength(2);
      expect(f.read().tracks[0]).toEqual(original.tracks[0]);
    } else {
      expect(f.client.timeline.change).not.toHaveBeenCalled();
      expect(f.read()).toEqual(original);
    }
  },
);
it("does not start an audio boundary creation gesture while read-only", () => {
  const f = setup(true, false);
  const root = f.clip.closest<HTMLElement>(".canvas-timeline")!;
  const original = structuredClone(f.read());
  const lane = root.querySelector<HTMLElement>(
    '.timeline-lane[data-kind="audio"]',
  )!;
  jest.spyOn(lane, "getBoundingClientRect").mockReturnValue({
    top: 100,
    bottom: 132,
  } as DOMRect);
  f.setWritable(false);
  fireEvent.pointerDown(f.clip, { clientX: 100, clientY: 110, pointerId: 1 });
  fireEvent.pointerMove(f.clip, { clientX: 100, clientY: 138, pointerId: 1 });
  fireEvent.pointerUp(f.clip, { clientX: 100, clientY: 138, pointerId: 1 });
  expect(f.client.timeline.change).not.toHaveBeenCalled();
  expect(f.read()).toEqual(original);
});

function fullscreenAPI() {
  let element: Element | null = null;
  const change = (next: Element | null) => {
    element = next;
    fireEvent(document, new Event("fullscreenchange"));
  };
  const request = mockFn(async function (this: HTMLElement) {
    change(this);
  });
  const exit = mockFn(async () => {
    change(null);
  });
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  Object.defineProperty(document, "exitFullscreen", {
    configurable: true,
    value: exit,
  });
  Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
    configurable: true,
    value: request,
  });
  return { request, exit, change };
}
it("toggles player fullscreen through the real API contract and reflects external fullscreen exit", async () => {
  const api = fullscreenAPI();
  const f = setup();
  await act(async () => {
    fireEvent.click(f.ui.getByRole("button", { name: "全屏播放" }));
  });
  expect(api.request).toHaveBeenCalledTimes(1);
  const exit = f.ui.getByRole("button", { name: "退出全屏播放" });
  expect(exit.getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    fireEvent.click(exit);
  });
  expect(api.exit).toHaveBeenCalledTimes(1);
  expect(
    f.ui.getByRole("button", { name: "全屏播放" }).getAttribute("aria-pressed"),
  ).toBe("false");
  await act(async () => {
    fireEvent.click(f.ui.getByRole("button", { name: "全屏播放" }));
  });
  act(() => api.change(null));
  expect(f.ui.getByRole("button", { name: "全屏播放" })).toBeTruthy();
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});
it.each(["before", "after"])(
  "keeps the editor open when Escape arrives %s fullscreenchange",
  async (order) => {
    const api = fullscreenAPI();
    const f = setup(false, true, true);
    fireEvent.click(f.ui.getByRole("button", { name: "全屏编辑" }));
    const dialog = f.ui.getByRole("dialog", { name: "时间线" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "全屏播放" }));
    });
    // Model the browser's single Escape gesture independently of the test host's render time.
    const now = performance.now();
    const clock = jest.spyOn(performance, "now").mockReturnValue(now);
    if (order === "after") act(() => api.change(null));
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(f.ui.queryByRole("dialog", { name: "时间线" })).not.toBeNull();
    expect(api.exit).toHaveBeenCalledTimes(order === "before" ? 1 : 0);
    expect(document.fullscreenElement).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "全屏播放" }),
    ).toBeTruthy();
    clock.mockReturnValue(now + 500);
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(f.ui.queryByRole("dialog", { name: "时间线" })).toBeNull();
  },
);
it("keeps normal editor state after a denied fullscreen request", async () => {
  const api = fullscreenAPI();
  api.request.mockRejectedValueOnce(new Error("not allowed"));
  const f = setup();
  await act(async () => {
    fireEvent.click(f.ui.getByRole("button", { name: "全屏播放" }));
  });
  expect(await screen.findByText("浏览器未允许全屏播放")).toBeTruthy();
  expect(f.ui.queryByRole("button", { name: "退出全屏播放" })).toBeNull();
});

it("releases owned fullscreen state when its workspace unmounts", async () => {
  const api = fullscreenAPI();
  const f = setup();
  await act(async () => {
    fireEvent.click(f.ui.getByRole("button", { name: "全屏播放" }));
  });
  f.ui.unmount();
  expect(api.exit).toHaveBeenCalledTimes(1);
  expect(document.fullscreenElement).toBeNull();
});

it.each(["button", "keyboard"])(
  "restores volume slider and playback gain after undoing a keyboard volume commit via %s",
  (mode) => {
    const f = setup(true, false);
    const original = structuredClone(f.read());
    const slider = f.ui.getByRole("slider", { name: "片段音量" });
    fireEvent.keyDown(slider, { key: "Home" });
    expect(f.read().clips[0].volume).toBe(0);
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    f.client.timeline.history.mockImplementation(() =>
      f.replaceTimeline(original),
    );
    if (mode === "keyboard")
      fireEvent.keyDown(slider, { key: "z", ctrlKey: true });
    else fireEvent.click(f.ui.getByRole("button", { name: "撤销" }));
    expect(f.ui.getByRole("button", { name: "静音片段" })).toBeTruthy();
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
    expect(
      mockedFunction(TimelinePreview).mock.calls.at(-1)![0].timeline.clips[0]
        .volume,
    ).toBe(1);
  },
);
it("discards a stale volume draft when a collaborator changes the canonical timeline", () => {
  const f = setup(true, false);
  const slider = f.ui.getByRole("slider", { name: "片段音量" });
  fireEvent.keyDown(slider, { key: "Home" });
  const remote = editTimeline(f.read(), {
    type: "clip",
    id: f.read().clips[0].id,
    patch: { volume: 0.7 },
  });
  act(() => f.replaceTimeline(remote));
  expect(slider.getAttribute("aria-valuenow")).toBe("70");
  expect(
    mockedFunction(TimelinePreview).mock.calls.at(-1)![0].timeline.clips[0]
      .volume,
  ).toBe(0.7);
});
it("updates major labels and minor ruler spacing when zoom changes", () => {
  const f = setup();
  const ruler = f.ui.container.querySelector<HTMLElement>(".timeline-ruler")!;
  const zoom = f.ui.getByRole("slider", { name: "时间线缩放" });
  expect(ruler.querySelectorAll("span")[1].textContent).toBe("00:05");
  fireEvent.keyDown(zoom, { key: "End" });
  expect(ruler.querySelectorAll("span")[1].textContent).toBe("00:01");
  expect(ruler.style.backgroundSize).toBe("18px 5px");
  fireEvent.keyDown(zoom, { key: "Home" });
  expect(ruler.querySelectorAll("span")[1].textContent).toBe("00:05");
  expect(ruler.style.backgroundSize).toBe("14px 5px");
});
it("aligns first-video trim headroom across lanes, ruler and playhead and restores on undo", () => {
  const f = setup();
  const original = structuredClone(f.read());
  const trimmed = editTimeline(original, {
    type: "resize",
    id: original.clips[0].id,
    edge: "left",
    delta: 1000,
  });
  act(() => f.replaceTimeline(trimmed));
  const root = f.ui.container;
  expect(
    parseFloat(
      root.querySelector<HTMLElement>(".timeline-lane")!.style.marginLeft,
    ) +
      parseFloat(
        root.querySelector<HTMLElement>(".timeline-track-control")!.style.width,
      ),
  ).toBeCloseTo(73.4);
  expect(
    root.querySelector<HTMLElement>(".timeline-ruler")!.style.marginLeft,
  ).toBe("73.4px");
  expect(
    root.querySelector<HTMLElement>(".timeline-playhead-slider")!.style.left,
  ).toBe("73.4px");
  expect(
    root.querySelector<HTMLElement>(".timeline-tracks-scroll")!.scrollLeft,
  ).toBeCloseTo(21.4);
  act(() => f.replaceTimeline(original));
  expect(
    root.querySelector<HTMLElement>(".timeline-lane")!.style.marginLeft,
  ).toBe("8px");
  expect(
    root.querySelector<HTMLElement>(".timeline-ruler")!.style.marginLeft,
  ).toBe("52px");
  expect(
    root.querySelector<HTMLElement>(".timeline-tracks-scroll")!.scrollLeft,
  ).toBe(0);
});
it("includes viewport scrolling in trim distance and cancels on lost capture", () => {
  const f = setup();
  const trimmed = editTimeline(f.read(), {
    type: "resize",
    id: f.read().clips[0].id,
    edge: "left",
    delta: 1000,
  });
  act(() => f.replaceTimeline(trimmed));
  const scroll = f.ui.container.querySelector<HTMLElement>(
    ".timeline-tracks-scroll",
  )!;
  const handle = f.ui.getByRole("slider", { name: /左边缘裁剪/ });
  fireEvent.pointerDown(handle, { clientX: 150, pointerId: 31 });
  scroll.scrollLeft = 10.7;
  fireEvent.pointerMove(handle, { clientX: 150, pointerId: 31 });
  fireEvent.pointerUp(handle, { clientX: 150, pointerId: 31 });
  expect(f.read().clips[0].source_start_ms).toBe(500);
  expect(f.read().clips[0].duration_ms).toBe(3500);
  const count = f.client.timeline.change.mock.calls.length;
  fireEvent.pointerDown(handle, { clientX: 150, pointerId: 32 });
  fireEvent.pointerMove(handle, { clientX: 160, pointerId: 32 });
  fireEvent.lostPointerCapture(handle, { pointerId: 32 });
  fireEvent.pointerUp(handle, { clientX: 160, pointerId: 32 });
  expect(f.client.timeline.change).toHaveBeenCalledTimes(count);
});

it.each(["trim", "drag"] as const)(
  "consumes Escape during an active %s before the real Dialog dismiss handler, then allows ordinary dismissal",
  (gesture) => {
    const f = setup(false, true, true);
    fireEvent.click(f.ui.getByRole("button", { name: "全屏编辑" }));
    const dialog = f.ui.getByRole("dialog", { name: "时间线" });
    const clip = within(dialog).getByRole("button", { name: /测试片段，/ });
    fireEvent.click(clip);
    const shell = clip.closest<HTMLElement>(".timeline-clip-shell")!;
    const originalWidth = shell.style.width;
    const target =
      gesture === "trim"
        ? within(dialog).getByRole("slider", { name: /右边缘裁剪/ })
        : clip;
    fireEvent.pointerDown(target, { clientX: 100, pointerId: 7 });
    fireEvent.pointerMove(target, { clientX: 78.6, pointerId: 7 });
    if (gesture === "trim") expect(shell.style.width).not.toBe(originalWidth);
    else expect(shell.style.transform).not.toBe("");
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    // Radix installs its real document capture listener; dispatch through the DOM.
    act(() => {
      document.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(f.ui.queryByRole("dialog", { name: "时间线" })).not.toBeNull();
    expect(shell.style.width).toBe(originalWidth);
    expect(shell.style.transform).toBe("");
    fireEvent.pointerUp(target, { clientX: 78.6, pointerId: 7 });
    expect(f.read().clips[0].duration_ms).toBe(4000);
    expect(f.client.timeline.change).not.toHaveBeenCalled();
    expect(f.client.timeline.history).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(f.ui.queryByRole("dialog", { name: "时间线" })).toBeNull();
  },
);

function snappingDragFixture() {
  const f = setup(true, false);
  const lane = f.clip.closest<HTMLElement>(".timeline-lane")!;
  jest.spyOn(lane, "getBoundingClientRect").mockReturnValue({
    top: 100,
    bottom: 132,
  } as DOMRect);
  const playhead = f.ui.getByRole("slider", { name: "时间线播放头" });
  fireEvent.keyDown(playhead, { key: "ArrowRight" });
  fireEvent.keyDown(playhead, { key: "ArrowRight" });
  const point = (seconds: number) => ({
    clientX: 100 + seconds * 21.4,
    clientY: 110,
    pointerId: 9,
  });
  return { ...f, point };
}
it("retains one audio drag snap inside twelve pixels and commits only on release", () => {
  const f = snappingDragFixture();
  fireEvent.pointerDown(f.clip, f.point(0));
  fireEvent.pointerMove(f.clip, f.point(1.7));
  expect(f.shell.style.transform).toBe("translate(42.8px, 0px)");
  fireEvent.pointerMove(f.clip, f.point(1.5));
  expect(f.shell.style.transform).toBe("translate(42.8px, 0px)");
  expect(f.client.timeline.change).not.toHaveBeenCalled();
  fireEvent.pointerUp(f.clip, f.point(1.5));
  expect(f.read().clips[0].start_ms).toBe(2000);
  expect(f.client.timeline.change).toHaveBeenCalledTimes(1);
});
it.each(["Escape", "pointer", "permission", "capture"])(
  "discards audio snap state on %s before a new gesture",
  (cancellation) => {
    const f = snappingDragFixture();
    fireEvent.pointerDown(f.clip, f.point(0));
    fireEvent.pointerMove(f.clip, f.point(1.7));
    if (cancellation === "Escape") fireEvent.keyDown(window, { key: "Escape" });
    else if (cancellation === "pointer")
      fireEvent.pointerCancel(f.clip, f.point(1.7));
    else if (cancellation === "capture")
      fireEvent.lostPointerCapture(f.clip, f.point(1.7));
    else {
      f.setWritable(false);
      f.setWritable(true);
    }
    expect(f.shell.style.transform).toBe("");
    fireEvent.pointerUp(f.clip, f.point(1.5));
    expect(f.client.timeline.change).not.toHaveBeenCalled();
    fireEvent.pointerDown(f.clip, f.point(0));
    fireEvent.pointerMove(f.clip, f.point(1.5));
    fireEvent.pointerUp(f.clip, f.point(1.5));
    expect(f.read().clips[0].start_ms).toBe(1500);
    expect(f.client.timeline.change).toHaveBeenCalledTimes(1);
  },
);

it.each([0.5, 1, 2])(
  "seeks from the ruler origin through canvas scale %s even when read-only, without editing",
  (scale) => {
    const f = setup();
    f.setWritable(false);
    const root = f.clip.closest<HTMLElement>(".canvas-timeline")!;
    Object.defineProperty(root, "offsetWidth", {
      configurable: true,
      value: 600,
    });
    jest.spyOn(root, "getBoundingClientRect").mockReturnValue({
      width: 600 * scale,
    } as DOMRect);
    const ruler = root.querySelector<HTMLElement>(".timeline-ruler")!;
    jest.spyOn(ruler, "getBoundingClientRect").mockReturnValue({
      left: 64,
      width: 960 * scale,
    } as DOMRect);
    const playhead = f.ui.getByRole("slider", { name: "时间线播放头" });
    fireEvent.pointerDown(ruler, { clientX: 64 + 32.1 * scale, pointerId: 3 });
    expect(playhead.getAttribute("aria-valuenow")).toBe("1500");
    fireEvent.pointerMove(ruler, { clientX: 64 + 42.8 * scale, pointerId: 3 });
    expect(Number(playhead.getAttribute("aria-valuenow"))).toBeCloseTo(2000);
    fireEvent.pointerUp(ruler, { clientX: 64 + 42.8 * scale, pointerId: 3 });
    fireEvent.pointerMove(ruler, { clientX: 64 + 64.2 * scale, pointerId: 3 });
    expect(Number(playhead.getAttribute("aria-valuenow"))).toBeCloseTo(2000);
    expect(f.client.timeline.change).not.toHaveBeenCalled();
    expect(f.client.timeline.history).not.toHaveBeenCalled();
  },
);
it("pauses ruler seeking, clamps bounds and restores the initial position on Escape", () => {
  const f = setup();
  const ruler = f.clip
    .closest<HTMLElement>(".canvas-timeline")!
    .querySelector<HTMLElement>(".timeline-ruler")!;
  jest.spyOn(ruler, "getBoundingClientRect").mockReturnValue({
    left: -100,
    width: 960,
  } as DOMRect);
  const playhead = f.ui.getByRole("slider", { name: "时间线播放头" });
  fireEvent.keyDown(playhead, { key: "ArrowRight" });
  fireEvent.click(f.ui.getByRole("button", { name: "播放时间线预览" }));
  fireEvent.pointerDown(ruler, { clientX: -67.9, pointerId: 4 });
  expect(f.ui.getByRole("button", { name: "播放时间线预览" })).toBeTruthy();
  fireEvent.pointerMove(ruler, { clientX: -200, pointerId: 4 });
  expect(playhead.getAttribute("aria-valuenow")).toBe("0");
  fireEvent.pointerMove(ruler, { clientX: 1000, pointerId: 4 });
  expect(playhead.getAttribute("aria-valuenow")).toBe("4000");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(playhead.getAttribute("aria-valuenow")).toBe("1000");
  fireEvent.pointerUp(ruler, { clientX: 1000, pointerId: 4 });
  expect(playhead.getAttribute("aria-valuenow")).toBe("1000");
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});

it("retries only failed authorization reads without pausing healthy preview playback", () => {
  const f = setup();
  const healthyID = f.read().clips[0].asset_id!;
  const failedID = crypto.randomUUID();
  const healthy = {
    asset: { id: healthyID, kind: "video", file_name: "健康视频" },
    url: "https://media.example/healthy.mp4",
  };
  mediaState.media = { [healthyID]: healthy };
  mediaState.errors = { [failedID]: "素材服务暂时不可用，请稍后重试。" };
  act(() =>
    f.replaceTimeline(
      editTimeline(f.read(), {
        type: "add",
        assets: [
          {
            asset: {
              id: failedID,
              kind: "audio",
              duration_ms: 7000,
              file_name: "失败音频",
            },
          },
        ],
      }),
    ),
  );
  fireEvent.click(f.ui.getByRole("button", { name: "播放时间线预览" }));
  fireEvent.click(f.ui.getByRole("button", { name: "重新读取 失败音频" }));
  expect(mediaState.retry.mock.calls).toEqual([[failedID]]);
  const preview = mockedFunction(TimelinePreview).mock.calls.at(-1)![0];
  expect(preview.playing).toBe(true);
  expect(preview.media[healthyID]).toBe(healthy);
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});
it("offers a scoped retry for media element failures and drops stale failure state after replacement", () => {
  const f = setup();
  const assetID = f.read().clips[0].asset_id!;
  const source = {
    asset: { id: assetID, kind: "video", file_name: "测试片段" },
    url: "https://media.example/video.mp4",
    retryGeneration: 1,
  };
  mediaState.media = { [assetID]: source };
  act(() => f.replaceTimeline(f.read()));
  const latest = () => mockedFunction(TimelinePreview).mock.calls.at(-1)![0];
  act(() => latest().onError("无法播放：测试片段", source));
  const retry = f.ui.getByRole("button", { name: "重新读取 测试片段" });
  fireEvent.click(retry);
  expect(mediaState.retry.mock.calls).toEqual([[assetID]]);
  expect(f.ui.queryByText("无法播放：测试片段")).toBeNull();
  act(() => latest().onError("无法播放：测试片段", source));
  mediaState.media = { [assetID]: { ...source, retryGeneration: 2 } };
  act(() => f.replaceTimeline(f.read()));
  expect(f.ui.queryByText("无法播放：测试片段")).toBeNull();
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});

it("全屏打开时暂停紧凑实例的预览读取，关闭后原实例恢复", () => {
  const f = setup(false, false, true);
  expect(mediaState.read.mock.lastCall?.[3]).toBe(true);
  mediaState.read.mockClear();
  fireEvent.click(f.ui.getByRole("button", { name: "全屏编辑" }));
  expect(mediaState.read.mock.calls.map((call) => call[3])).toContain(false);
  expect(mediaState.read.mock.calls.map((call) => call[3])).toContain(true);
  const dialog = f.ui.getByRole("dialog", { name: "时间线" });
  mediaState.read.mockClear();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "关闭时间线编辑器" }),
  );
  expect(mediaState.read.mock.calls.some((call) => call[3] === true)).toBe(
    true,
  );
  expect(mediaState.retry).not.toHaveBeenCalled();
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});

it("紧凑时间线提供三类素材来源，空画布来源不改时间线", async () => {
  const f = setup(false, true, true);
  const trigger = f.ui.getByRole("button", { name: /添加素材到/ });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  const menu = await screen.findByRole("menu");
  expect(within(menu).getByRole("menuitem", { name: "本地上传" })).toBeTruthy();
  expect(
    within(menu).getByRole("menuitem", { name: "从资产库添加" }),
  ).toBeTruthy();
  const before = JSON.stringify(f.read());
  f.client.timeline.change.mockClear();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "从画布选择" }));
  expect(JSON.stringify(f.read())).toBe(before);
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});

it.each(["Escape", "button"])(
  "restores compact entry focus after editor closes via %s",
  async (method) => {
    const f = setup(false, true, true);
    const entry = f.ui.getByRole("button", { name: "全屏编辑" });
    entry.focus();
    fireEvent.click(entry);
    const dialog = screen.getByRole("dialog", { name: "时间线" });
    if (method === "Escape")
      fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    else
      fireEvent.click(
        within(dialog).getByRole("button", { name: "关闭时间线编辑器" }),
      );
    await waitFor(() => expect(document.activeElement).toBe(entry));
    expect(screen.queryByRole("dialog", { name: "时间线" })).toBeNull();
    expect(f.client.timeline.change).not.toHaveBeenCalled();
  },
);

function selectAssetTab(name: string) {
  fireEvent.keyDown(screen.getByRole("tab", { name }), { key: "Enter" });
}
it("短剧画布全屏编辑共用音乐和识别，关闭后回到原节点", async () => {
  const f = setup(false, true, true, [], true);
  const entry = f.ui.getByRole("button", { name: "全屏编辑" });
  fireEvent.click(entry);
  const dialog = screen.getByRole("dialog", { name: "时间线" });
  selectAssetTab("音乐库");
  fireEvent.click(within(dialog).getByRole("radio", { name: "温暖治愈" }));
  expect(
    within(dialog).getByRole("button", { name: "试听 窗边的光" }),
  ).toBeTruthy();
  expect(
    within(dialog).queryByRole("button", { name: "试听 走廊尽头" }),
  ).toBeNull();
  selectAssetTab("字幕");
  expect(within(dialog).getByRole("button", { name: "智能识别" })).toBeTruthy();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "关闭时间线编辑器" }),
  );
  await waitFor(() => expect(document.activeElement).toBe(entry));
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});
it("窄屏从工具栏添加字幕，定位时让出预览并可返回字幕列表", async () => {
  jest.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(360);
  const f = setup(false, false, false, [], true);
  const button = (name: string) =>
    screen.getByLabelText(name, { selector: "button" });
  expect(button("显示资产库")).toBeTruthy();
  fireEvent.click(button("添加字幕"));
  fireEvent.change(screen.getByLabelText("字幕内容"), {
    target: { value: "窄屏定位" },
  });
  fireEvent.change(screen.getByLabelText("开始时间（秒）"), {
    target: { value: "0.8" },
  });
  fireEvent.click(screen.getByText("保存字幕"));
  fireEvent.click(button("显示资产库"));
  selectAssetTab("字幕");
  fireEvent.click(button("定位字幕 窄屏定位"));
  const reopen = button("显示资产库");
  await waitFor(() => expect(document.activeElement).toBe(reopen));
  expect(
    screen
      .getByRole("slider", { name: "时间线播放头" })
      .getAttribute("aria-valuenow"),
  ).toBe("800");
  fireEvent.click(reopen);
  expect(button("编辑字幕 窄屏定位")).toBeTruthy();
  expect(f.client.timeline.change).toHaveBeenCalledTimes(1);
});
it("普通时间线不显示短剧字幕入口", () => {
  setup();
  expect(screen.queryByLabelText("添加字幕")).toBeNull();
});
it("在短剧剪辑里新建、修改、定位和隐藏字幕，继续使用同一条时间线", () => {
  const f = setup(false, false, false, [], true);
  selectAssetTab("字幕");
  fireEvent.click(screen.getByRole("button", { name: "新建字幕" }));
  fireEvent.change(screen.getByLabelText("字幕内容"), {
    target: { value: "邮局的灯亮了。" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存字幕" }));
  const cue = f.read().clips.find((c) => c.kind === "subtitle")!;
  expect(cue).toMatchObject({
    text: "邮局的灯亮了。",
    start_ms: 0,
    duration_ms: 3000,
  });
  expect(cue.asset_id).toBeUndefined();
  expect(screen.getByText("00:00.000 – 00:03.000")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "编辑字幕 邮局的灯亮了。" }),
  );
  fireEvent.change(screen.getByLabelText("开始时间（秒）"), {
    target: { value: "0.625" },
  });
  fireEvent.change(screen.getByLabelText("字幕内容"), {
    target: { value: "雨停了。" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存字幕" }));
  expect(screen.getByText("00:00.625 – 00:03.000")).toBeTruthy();
  expect(f.read().clips.find((c) => c.id === cue.id)).toMatchObject({
    text: "雨停了。",
    start_ms: 625,
    duration_ms: 2375,
  });
  expect(
    screen
      .getByRole("slider", { name: "时间线播放头" })
      .getAttribute("aria-valuenow"),
  ).toBe("625");
  fireEvent.click(screen.getByRole("button", { name: "隐藏 字幕轨道" }));
  expect(f.read().tracks.find((t) => t.id === cue.track_id)).toMatchObject({
    visible: false,
    muted: false,
  });
  selectAssetTab("资产库");
  fireEvent.click(screen.getByRole("button", { name: /^雨停了。，/ }));
  expect(
    screen.getByRole("tab", { name: "字幕" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(f.client.timeline.change).toHaveBeenCalledTimes(3);
});
it("字幕编辑遇到画布恢复时保留输入，避免在新版本覆盖原片", () => {
  const f = setup(false, false, false, [], true);
  selectAssetTab("字幕");
  fireEvent.click(screen.getByRole("button", { name: "新建字幕" }));
  fireEvent.change(screen.getByLabelText("字幕内容"), {
    target: { value: "继续投递。" },
  });
  f.replaceEpoch();
  fireEvent.click(screen.getByRole("button", { name: "保存字幕" }));
  expect(screen.getByText(/画布已恢复到其他版本/)).toBeTruthy();
  expect((screen.getByLabelText("字幕内容") as HTMLTextAreaElement).value).toBe(
    "继续投递。",
  );
  expect(f.client.timeline.change).not.toHaveBeenCalled();
});

it("项目音乐支持按文件名筛选、加入时间线，并在只读状态禁止修改", async () => {
  const f = setup(true, false, false, [], true);
  const id = f.read().clips[0].asset_id!;
  mediaState.media[id] = {
    asset: {
      id,
      kind: "audio",
      project_id: "project",
      file_name: "环境.wav",
      duration_ms: 4000,
    },
    url: "https://media.example/quiet.wav",
  };
  f.setWritable(true);
  selectAssetTab("音乐库");
  const input = screen.getByRole("searchbox", { name: "搜索音乐" });
  const add = () =>
    screen.getByRole("button", { name: "添加音乐 环境.wav 到时间线" });
  fireEvent.change(input, { target: { value: "abc" } });
  expect(screen.getByText("未找到匹配的音乐")).toBeTruthy();
  fireEvent.change(input, { target: { value: " 环境 " } });
  expect(screen.getByRole("button", { name: "试听 环境.wav" })).toBeTruthy();
  fireEvent.click(add());
  await waitFor(() => expect(f.read().clips).toHaveLength(2));
  expect(f.read().imported_assets).toEqual([id]);
  expect(f.read().clips.map((c) => c.asset_id)).toEqual([id, id]);
  f.setWritable(false);
  expect((add() as HTMLButtonElement).disabled).toBe(true);
  expect(
    (screen.getByRole("button", { name: "导入音乐" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});
