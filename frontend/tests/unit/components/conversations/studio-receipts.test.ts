import { expect, it } from "@jest/globals";
import { studioReceipts } from "@/components/conversations/studio-receipts";
const scene = (n: number, id = "ep") => ({
  event_type: "episode.scene.completed",
  payload: { scene: n, episode_id: id, total: 8, shots: 3, title: "站台" },
});
it("续做不把场号当进度，去重并隔离其他集和错误回执", () => {
  const result = studioReceipts(
    [scene(5), scene(5), scene(6, "other"), scene(9), scene(2)],
    "ep",
  );
  expect(result?.scenes.map((x) => x.scene)).toEqual([2, 5]);
  expect(result?.shots).toBe(6);
  expect(result?.complete).toBe(false);
});
it("重连只有终态仍能显示整集，错误总数不覆盖正文", () => {
  const end = {
    event_type: "run.completed",
    payload: {
      episode_storyboard: { episode_id: "ep", scenes: 8, written: 2 },
    },
  };
  expect(studioReceipts([end], "ep")).toMatchObject({
    complete: true,
    total: 8,
    written: 2,
  });
  expect(studioReceipts([end], "other")).toBeUndefined();
  expect(
    studioReceipts(
      [
        scene(5),
        {
          ...end,
          payload: {
            episode_storyboard: { episode_id: "ep", scenes: 2, written: 5 },
          },
        },
      ],
      "ep",
    )?.complete,
  ).toBe(false);
});
