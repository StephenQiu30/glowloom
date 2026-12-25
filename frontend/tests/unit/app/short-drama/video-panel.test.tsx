import { useEffect } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SWRConfig } from "swr";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const guard = (() => ({
  flush: mockFn(),
  seed: mockFn(),
  list: mockFn(),
  preview: mockFn(),
  project: "11111111-1111-4111-8111-111111111111",
  videos: [
    "11111111-1111-4111-8111-111111111112",
    "11111111-1111-4111-8111-111111111113",
  ],
}))();

jest.doMock("@/api/media", () => ({
  listMediaAssets: guard.list,
  getMediaPreview: guard.preview,
}));

function video(id: string, index: number) {
  return {
    id,
    project_id: guard.project,
    kind: "video",
    mime_type: "video/mp4",
    revision: 1,
    duration_ms: 8000,
    byte_size: 1000,
    file_name: `素材${index + 1}.mp4`,
  };
}

jest.doMock("@/components/media/upload-dialog", () => ({
  UploadDialog: ({
    onUploaded,
  }: {
    onUploaded: (asset: API.AssetSummary) => Promise<void>;
  }) => (
    <button onClick={() => void onUploaded(video(guard.videos[1], 1))}>
      完成测试上传
    </button>
  ),
}));

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default: () =>
    function Generation({
      onCloseGuard,
      draftID,
      seed,
    }: {
      draftID?: string;
      onCloseGuard: (value: (() => Promise<boolean>) | null) => void;
      seed: {
        composer: { references: Array<{ source: { sourceId: string } }> };
      };
    }) {
      guard.seed(seed);
      useEffect(() => {
        onCloseGuard(guard.flush);
        return () => onCloseGuard(null);
      }, [onCloseGuard]);
      return (
        <div aria-label="转绘编辑器">
          {draftID ?? seed.composer.references[0]?.source.sourceId}
        </div>
      );
    },
}));

const { VideoPanel } =
  require("@/app/short-drama/video-panel") as typeof import("@/app/short-drama/video-panel");

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});
function openVideoPanel(initialInput?: {
  style: string;
  market: string;
  uploadedID: string;
  draftID?: string;
  translation?: { source: string; target: string };
}) {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <VideoPanel
        project={{
          id: guard.project,
          canvas_id: null,
          name: "短剧",
          revision: 1,
          aspect_ratio: "16:9",
          style_key: null,
          update_time: new Date().toISOString(),
        }}
        owner="actor/space"
        canvas="/canvas"
        initialInput={initialInput}
        writable
        onLock={() => {}}
      />
    </SWRConfig>,
  );
}

function videoChooser() {
  return screen.getByRole("combobox", { name: /转绘源视频/ });
}

async function chooseVideo(name: string) {
  fireEvent.keyDown(videoChooser(), { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name }));
}

it("keeps manual redraw available and preserves its draft when a source switch cannot save", async () => {
  guard.list.mockResolvedValue({ items: guard.videos.map(video) });
  guard.flush.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  openVideoPanel();
  expect(screen.queryByRole("button", { name: "单镜制作" })).toBeNull();
  await chooseVideo("素材1.mp4");
  fireEvent.click(screen.getByRole("button", { name: "准备转绘" }));
  await screen.findByText(guard.videos[0]);
  await chooseVideo("素材2.mp4");
  fireEvent.click(screen.getByRole("button", { name: "准备转绘" }));
  await waitFor(() => expect(guard.flush).toHaveBeenCalledTimes(1));
  expect(screen.getByText(guard.videos[0])).toBeTruthy();
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "准备转绘" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "准备转绘" }));
  await screen.findByText(guard.videos[1]);
  expect(guard.flush).toHaveBeenCalledTimes(2);
});

it("continues past a full page of ineligible videos and uses the later source", async () => {
  const nextCursor = "next-project-videos";
  guard.list.mockImplementation(
    async ({ cursor, limit }: API.listMediaAssetsParams) =>
      cursor === nextCursor
        ? { items: [video(guard.videos[1], 1)] }
        : {
            items: Array.from({ length: limit ?? 1 }, (_, index) => ({
              ...video(
                `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
                index,
              ),
              duration_ms: 2000,
            })),
            next_cursor: nextCursor,
          },
  );
  openVideoPanel();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多视频" }));
  await chooseVideo("素材2.mp4");
  fireEvent.click(screen.getByRole("button", { name: "准备转绘" }));
  expect(await screen.findByText(guard.videos[1])).toBeTruthy();
  expect(screen.queryByRole("button", { name: "加载更多视频" })).toBeNull();
});

it("selects the accepted upload when the refreshed page precedes that video", async () => {
  guard.list.mockResolvedValue({
    items: [video(guard.videos[0], 0)],
    next_cursor: "next",
  });
  openVideoPanel();
  await chooseVideo("素材1.mp4");
  fireEvent.click(screen.getByRole("button", { name: "上传视频素材" }));
  fireEvent.click(screen.getByRole("button", { name: "完成测试上传" }));
  await waitFor(() => expect(videoChooser().textContent).toBe("素材2.mp4"));
  fireEvent.click(screen.getByRole("button", { name: "准备转绘" }));
  expect(await screen.findByText(guard.videos[1])).toBeTruthy();
});

it("用服务端回执重开草稿和当前页以外的项目视频", async () => {
  const assetID = guard.videos[1],
    draftID = "22222222-1111-4111-8111-111111111111";
  guard.list.mockResolvedValue({ items: [] });
  guard.preview.mockResolvedValue({ asset: video(assetID, 1) });
  openVideoPanel({ uploadedID: assetID, draftID, style: "", market: "" });
  expect(await screen.findByText(draftID)).toBeTruthy();
  await waitFor(() => expect(videoChooser().textContent).toBe("素材2.mp4"));
  expect(guard.preview).toHaveBeenCalledWith({
    pid: guard.project,
    asset_id: assetID,
  });
});

it("翻译草稿只绑定原片，使用音频翻配模式和目标语种", async () => {
  guard.list.mockResolvedValue({ items: guard.videos.map(video) });
  openVideoPanel({
    uploadedID: guard.videos[0],
    market: "",
    style: "",
    translation: { source: "zh", target: "ja" },
  });
  const button = screen.getByRole("button", { name: "准备翻译" });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
  await screen.findByText(guard.videos[0]);
  expect(guard.seed).toHaveBeenCalledWith(
    expect.objectContaining({
      capability: "audio",
      creationType: "audio",
      composer: expect.objectContaining({
        mode: "video_translation",
        params: expect.objectContaining({ target_language: "ja" }),
        references: [expect.objectContaining({ role: "dubbing_video" })],
      }),
    }),
  );
});
