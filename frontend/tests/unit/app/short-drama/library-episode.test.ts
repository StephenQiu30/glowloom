import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../test-mocks";
const get = mockFn();
const put = mockFn();
jest.doMock("@/api/agent", () => ({
  getAgentEpisodeProduction: get,
  setAgentEpisodeProduction: put,
}));
const { readDefinitions, saveEpisodeImage } =
  require("@/app/short-drama/library-episode") as typeof import("@/app/short-drama/library-episode");
const id = () => crypto.randomUUID();
const pid = id(),
  eid = id(),
  signal = new AbortController().signal;
const hall = { kind: "location", entry_id: id(), version_id: id() };
const watch = {
  kind: "prop",
  entry_id: id(),
  version_id: id(),
  image_id: id(),
  image_revision: 2,
};
const current = {
  episode_id: eid,
  canvas_id: id(),
  revision: 4,
  continuity: "old",
  scenes: [{}],
  definitions: [{ ...hall, name: "Hall" }, watch],
};
const photo = { project_id: pid, id: id(), revision: 3, kind: "image" };
const bound = { ...hall, image_id: photo.id, image_revision: 3 };
const saved = {
  ...current,
  revision: 5,
  continuity: "new",
  definitions: [watch, bound],
};
async function target() {
  get.mockResolvedValueOnce(current);
  return (await readDefinitions(pid, [eid]))[0]!;
}
afterEach(() => {
  get.mockReset();
  put.mockReset();
});
it("把图片版本写入选中的集与场景，按原版本保留其他引用并核验回执", async () => {
  const ref = await target();
  expect(ref.episodeID).toBe(eid);
  get.mockResolvedValueOnce(current);
  put.mockResolvedValueOnce(saved);
  expect(await saveEpisodeImage(pid, ref, photo, signal)).toEqual(saved);
  expect(put).toHaveBeenCalledWith(
    { pid, eid },
    { expected_revision: 4, references: [bound, watch] },
    { signal },
  );
  expect(current.definitions[0]).not.toHaveProperty("image_id");
  get.mockResolvedValueOnce(saved);
  expect(await saveEpisodeImage(pid, ref, photo, signal)).toEqual(saved);
  expect(put).toHaveBeenCalledTimes(1);
});
it("跨集结果和不属于项目的图片不可采用", async () => {
  get.mockResolvedValueOnce({ ...current, episode_id: id() });
  await expect(readDefinitions(pid, [eid])).rejects.toThrow();
  const ref = await target();
  for (const patch of [
    { project_id: id() },
    { revision: 0 },
    { kind: "video" },
    { id: "bad" },
  ])
    await expect(
      saveEpisodeImage(pid, ref, { ...photo, ...patch }, signal),
    ).rejects.toThrow();
  expect(put).not.toHaveBeenCalled();
});
it("原分集变更、已有分镜、已有图片及混入旧版本均不覆盖", async () => {
  const ref = await target();
  for (const patch of [
    { revision: 8 },
    { needs_review: true },
    { canvas_id: id() },
    { episode_id: id() },
    { continuity: "other" },
    { scenes: [{ deliveries: [{}] }] },
    { definitions: [watch, { ...hall, version_id: id() }] },
    { definitions: [{ ...bound, image_id: id() }, watch] },
    { definitions: [hall, hall] },
  ]) {
    get.mockResolvedValueOnce({ ...current, ...patch });
    await expect(saveEpisodeImage(pid, ref, photo, signal)).rejects.toThrow();
  }
  expect(put).not.toHaveBeenCalled();
});
it("回执缺少旧引用、绑定到其他照片或修订错误时不宣布成功", async () => {
  const ref = await target();
  for (const patch of [
    { revision: 6 },
    { canvas_id: id() },
    { episode_id: id() },
    { needs_review: true },
    { definitions: [bound] },
    { definitions: [{ ...bound, image_id: id() }, watch] },
    { definitions: [bound, { ...watch, image_revision: 5 }] },
  ]) {
    get.mockResolvedValueOnce(current);
    put.mockResolvedValueOnce({ ...saved, ...patch });
    await expect(saveEpisodeImage(pid, ref, photo, signal)).rejects.toThrow(
      "invalid_receipt",
    );
  }
});
