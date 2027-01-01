import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../test-mocks";
const get = mockFn();
const put = mockFn();
jest.doMock("@/api/agent", () => ({
  getAgentEpisodeProduction: get,
  setAgentEpisodeProduction: put,
}));
const { readDefinitions, saveEpisodeImage, libraryAppearances } =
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

it("只展示当前版本真实关联的集数，按集号去重，排除旧版本、已删除和错配记录", () => {
  const eps = [3, 1, 2, 4, 5, 6, 7].map((seq_no) => ({
    id: id(),
    seq_no,
    is_delete: seq_no === 4,
  }));
  const rows = eps.map((e) => ({ ...hall, episodeID: e.id, blocked: true }));
  const label = libraryAppearances(eps, [
    ...rows.slice(0, 4),
    rows[0]!,
    { ...rows[4]!, version_id: id() },
    { ...rows[5]!, kind: "prop" },
    { ...rows[6]!, episodeID: id() },
  ]);
  const entry = {
    head: { id: hall.entry_id, current_version_id: hall.version_id },
  };
  expect(label("location", entry)).toBe("第 1、2、3 集");
  expect(label("prop", entry)).toBe("第 6 集");
  expect(
    label("location", { head: { ...entry.head, current_version_id: id() } }),
  ).toBeUndefined();
  expect(libraryAppearances(eps, rows)("location", entry)).toBe(
    "第 1 集起 · 共 6 集",
  );
  expect(libraryAppearances(eps, undefined)("location", entry)).toBeUndefined();
});
