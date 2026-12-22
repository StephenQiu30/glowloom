import { beforeEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../../test-mocks";

const upload = mockFn(),
  preview = mockFn();
jest.doMock("@/api/media", () => ({
  uploadMediaAsset: upload,
  getMediaPreview: preview,
}));
const { importCharacterFiles, pendingCharacterFile } =
  require("@/components/canvas-editor/subject/character-materials") as typeof import("@/components/canvas-editor/subject/character-materials");
const pid = crypto.randomUUID();
const image = () => ({
  project_id: pid,
  kind: "image",
  id: crypto.randomUUID(),
  revision: 2,
  width: 560,
  height: 1024,
});
const files = () =>
  ["立绘图", "肖像特写", "三视图"].map((name) =>
    pendingCharacterFile(
      new File(["ok"], name + ".webp", { type: "image/webp" }),
    ),
  );
const receipt = (asset: ReturnType<typeof image>) => ({
  asset,
  url: "https://example.test/preview",
  expires_at: new Date(Date.now() + 60_000).toISOString(),
});
beforeEach(() => {
  upload.mockReset();
  preview.mockReset();
});
it("只在明确确认后转存，上传结果不确定时保留原键，已上传的图片只复读", async () => {
  const list = files(),
    items = [image(), image(), image()];
  const controller = new AbortController();
  const run = (confirmed: boolean) =>
    importCharacterFiles(pid, list, confirmed, controller.signal, () => {});
  await expect(run(false)).rejects.toThrow("使用权限");
  expect(upload).not.toHaveBeenCalled();
  upload
    .mockResolvedValueOnce({ asset: items[0] })
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({ asset: items[1] })
    .mockResolvedValueOnce({ asset: items[2] });
  preview.mockImplementation(async ({ asset_id }: { asset_id: string }) =>
    receipt(items.find((asset) => asset.id === asset_id)!),
  );
  await expect(run(true)).rejects.toThrow("timeout");
  const results = await run(true);
  expect(results.map((v) => v.asset.id)).toEqual(items.map((v) => v.id));
  expect(upload).toHaveBeenCalledTimes(4);
  expect(upload.mock.calls[1][3]).toEqual(upload.mock.calls[2][3]);
  expect(upload.mock.calls[1][3]).not.toEqual(upload.mock.calls[0][3]);
  expect(preview).toHaveBeenCalledTimes(4);
});
it("预览修订不符时不继续上传，也不接受切换项目后的响应", async () => {
  const item = image(),
    list = files();
  const controller = new AbortController();
  upload.mockResolvedValueOnce({ asset: item });
  preview.mockResolvedValueOnce(receipt({ ...item, revision: 3 }));
  await expect(
    importCharacterFiles(pid, list, true, controller.signal, () => {}),
  ).rejects.toThrow();
  expect(upload).toHaveBeenCalledTimes(1);
  preview.mockImplementation(async () => {
    controller.abort();
    return receipt(item);
  });
  await expect(
    importCharacterFiles(pid, list, true, controller.signal, () => {}),
  ).rejects.toThrow();
  expect(upload).toHaveBeenCalledTimes(1);
});
