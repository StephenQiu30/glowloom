import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../../test-mocks";

const api = (() => ({ preview: mockFn() }))();

jest.doMock("@/api/media", () => ({ getMediaPreview: api.preview }));

const { SubjectNodeMedia } =
  require("@/components/canvas-editor/subject/subject-node-media") as typeof import("@/components/canvas-editor/subject/subject-node-media");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const projectID = "11111111-1111-4111-8111-111111111111";
const assetID = "22222222-2222-4222-8222-222222222222";
const base = Date.parse("2026-11-30T00:00:00Z");

function preview(
  kind: "image" | "audio" | "video",
  url: string,
  expiresAt = base + 30_000,
) {
  return {
    asset: { id: assetID, project_id: projectID, revision: 1, kind },
    url,
    expires_at: new Date(expiresAt).toISOString(),
  };
}

function player(
  label: string,
  kind: "image" | "audio" | "video" = "audio",
  revision = 1,
  voicePreview = false,
) {
  return (
    <SubjectNodeMedia
      label={label}
      media={{ asset_id: assetID, asset_revision: revision, kind }}
      config={{ version: 1 }}
      projectID={projectID}
      scopeID="current"
      interactive
      voicePreview={voicePreview}
    />
  );
}

beforeEach(() => {
  setCreationScope("current");
  jest.spyOn(Date, "now").mockReturnValue(base);
  jest.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  api.preview.mockReset();
  jest.restoreAllMocks();
});

it("卡片和设置共享在途读取，最后一个消费者离开后结束授权", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof preview>>();
  api.preview.mockReturnValueOnce(pending.promise);
  const card = render(player("卡片"));
  const dialog = render(player("设置"));
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
  const signal = api.preview.mock.calls[0][1].signal;
  dialog.unmount();
  expect(signal.aborted).toBe(false);
  const url = "https://fixture.test/signed-audio";
  await act(async () => pending.resolve(preview("audio", url)));
  expect(screen.getByLabelText("卡片")).toHaveProperty("src", url);
  const reopened = render(player("重开的设置"));
  const reopenedPlayer = await screen.findByLabelText("重开的设置");
  expect(api.preview).toHaveBeenCalledTimes(1);
  card.unmount();
  expect(signal.aborted).toBe(false);
  reopened.unmount();
  expect(reopenedPlayer.getAttribute("src")).toBeNull();
  expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
  expect(signal.aborted).toBe(true);
  api.preview.mockReturnValueOnce(new Promise(() => {}));
  render(player("新卡片"));
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
});

it("新设置不会使用已过期签名，原播放器仍可使用缓冲内容", async () => {
  const oldURL = "https://fixture.test/buffered";
  const newURL = "https://fixture.test/renewed";
  api.preview
    .mockResolvedValueOnce(preview("audio", oldURL))
    .mockResolvedValueOnce(preview("audio", newURL, base + 60_000));
  render(player("卡片"));
  const card = await screen.findByLabelText("卡片");
  expect(card).toHaveProperty("src", oldURL);
  mockedFunction(Date.now).mockReturnValue(base + 31_000);
  render(player("设置"));
  expect(await screen.findByLabelText("设置")).toHaveProperty("src", newURL);
  expect(card).toHaveProperty("src", oldURL);
  fireEvent.error(card);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByLabelText("卡片")).toHaveProperty("src", newURL);
  expect(api.preview).toHaveBeenCalledTimes(2);
});

it("素材修订变更需要独立核验，当前签名不跨授权代次", async () => {
  const url = "https://fixture.test/current";
  api.preview.mockResolvedValue(preview("audio", url));
  const card = render(player("原版本"));
  expect(await screen.findByLabelText("原版本")).toHaveProperty("src", url);
  const changed = render(player("其他修订", "audio", 2));
  expect(
    (await screen.findByText("素材已失效或无权读取")).textContent,
  ).toBeTruthy();
  expect(api.preview).toHaveBeenCalledTimes(2);
  const signal = api.preview.mock.calls[0][1].signal;
  act(() => setCreationScope(null));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByLabelText("原版本")).toBeNull();
  card.unmount();
  changed.unmount();
  act(() => setCreationScope("current"));
  render(player("重新授权"));
  await screen.findByLabelText("重新授权");
  expect(api.preview).toHaveBeenCalledTimes(3);
});

it("空间退休时解除图片的旧签名地址", async () => {
  const url = "https://fixture.test/image.png";
  api.preview.mockResolvedValue(preview("image", url));
  render(player("项目图片", "image"));
  const image = await screen.findByRole("img", { name: "项目图片" });
  expect(image.getAttribute("src")).toBe(url);
  act(() => setCreationScope(null));
  expect(image.getAttribute("src")).toBeNull();
  expect(screen.queryByRole("img", { name: "项目图片" })).toBeNull();
});

it.each(["audio", "video"] as const)(
  "%s 过期后加载失败，按原身份重试并恢复位置",
  async (kind) => {
    const oldURL = "https://fixture.test/old-signature";
    const newURL = "https://fixture.test/new-signature";
    api.preview
      .mockResolvedValueOnce(preview(kind, oldURL))
      .mockResolvedValueOnce(preview(kind, newURL, base + 90_000));
    render(player("项目音视频", kind));
    const first = await screen.findByLabelText<HTMLMediaElement>("项目音视频");
    expect(first.src).toBe(oldURL);
    mockedFunction(Date.now).mockReturnValue(base + 31_000);
    first.currentTime = 12;
    if (kind === "audio") {
      Object.defineProperty(first, "readyState", { value: 2 });
      fireEvent.timeUpdate(first);
      first.currentTime = 0;
    } else fireEvent.seeking(first);
    fireEvent.error(first);
    expect(screen.getByRole("status").textContent).toContain("播放地址已过期");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    const next = await screen.findByLabelText<HTMLMediaElement>("项目音视频");
    expect(next.src).toBe(newURL);
    Object.defineProperty(next, "duration", { value: 20 });
    fireEvent.loadedMetadata(next);
    expect(next.currentTime).toBe(12);
    expect(api.preview.mock.calls.map(([input]) => input)).toEqual([
      { pid: projectID, asset_id: assetID },
      { pid: projectID, asset_id: assetID },
    ]);
  },
);

it("shows the current time and duration in the voice popover, then releases its media lease", async () => {
  const url = "https://fixture.test/voice-sample";
  api.preview.mockResolvedValue(preview("audio", url));
  const pause = jest
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const popover = render(player("配音", "audio", 1, true));
  const play = await screen.findByRole("button", { name: "播放 配音" });
  const audio = popover.container.querySelector("audio")!;
  expect(audio.src).toBe(url);
  Object.defineProperty(audio, "duration", { value: 64.8 });
  Object.defineProperty(audio, "readyState", { value: 2 });
  fireEvent.loadedMetadata(audio);
  fireEvent.play(audio);
  audio.currentTime = 5.4;
  fireEvent.timeUpdate(audio);
  expect(play.textContent).toContain("00:05 / 01:04");
  expect(screen.getByRole("button", { name: "暂停 配音" })).toBeTruthy();
  expect(api.preview).toHaveBeenCalledTimes(1);
  popover.unmount();
  expect(audio.getAttribute("src")).toBeNull();
  expect(pause).toHaveBeenCalled();
});
