import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  episodeTextOptions,
  linkedEpisodeID,
  EpisodePrompt,
  ReviewScope,
  DraftEpisode,
} from "@/components/conversations/studio-episodes";

afterEach(cleanup);
const episodes = Array.from({ length: 60 }, (_, index) => ({
  id: "id" + (index + 1),
  seq_no: index + 1,
  title: index === 5 ? "第6集 归航" : `## EPISODE ${index + 1}`,
}));
const script = { episodes, current: "id19", read: jest.fn() };

it("引用菜单优先当前分集，搜索集号和标题，范围不会误绑定为一集", () => {
  expect(episodeTextOptions(script, "")[0]?.text).toBe("第 19 集");
  expect(episodeTextOptions(script, "6")[0]?.text).toBe("第 6 集");
  expect(episodeTextOptions(script, "归航")[0]?.text).toBe("第 6 集");
  expect(episodeTextOptions(script, "第60集")[0]?.text).toBe("第 60 集");
  expect(episodeTextOptions(script, "99")).toEqual([]);
  expect(
    linkedEpisodeID("请精读第 6 集，再看第6集原文", episodes, "id19"),
  ).toBe("id6");
  expect(
    linkedEpisodeID("对照第2集与第 51 集", episodes, "id19"),
  ).toBeUndefined();
  expect(linkedEpisodeID("请对照第 1～9 集", episodes, "id19")).toBeUndefined();
  expect(linkedEpisodeID("请查第 61 集", episodes, "id19")).toBeUndefined();
  expect(linkedEpisodeID("她呢？", episodes, "id19")).toBe("id19");
  expect(linkedEpisodeID("她呢？", episodes, "old")).toBeUndefined();
});
it("历史消息的集数跳转到对应正文，没有有效范围时原样展示", () => {
  const text = "请核对第 19 集与第60集，不推断第90集。";
  const { container } = render(<EpisodePrompt text={text} script={script} />);
  expect(container.textContent).toBe(text);
  expect(screen.getAllByRole("button")).toHaveLength(2);
  fireEvent.click(
    screen.getByRole("button", { name: "查看当前剧本第 60 集正文" }),
  );
  expect(script.read).toHaveBeenCalledWith("id60");
});
it("审稿范围在最后一集仍能选择相邻两集，用户操作前不写草稿", () => {
  const apply = jest.fn();
  render(<ReviewScope script={{ ...script, current: "id60" }} apply={apply} />);
  const start = screen.getByLabelText("审稿起始集") as HTMLSelectElement;
  const end = screen.getByLabelText("审稿结束集") as HTMLSelectElement;
  expect([start.value, end.value]).toEqual(["59", "60"]);
  fireEvent.change(start, { target: { value: "9" } });
  fireEvent.change(end, { target: { value: "19" } });
  expect(screen.getByText(/已选 11 集.*分轮/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "带入提示词" }));
  expect(apply).toHaveBeenCalledWith(
    expect.stringContaining("第 9 集至第 19 集"),
  );
});

it("可指定道具交接，切换集数不覆盖手选范围，确认之前不发起审稿", () => {
  const apply = jest.fn();
  const { rerender } = render(<ReviewScope script={script} apply={apply} />);
  fireEvent.click(screen.getByRole("radio", { name: "道具交接" }));
  fireEvent.change(screen.getByLabelText("审稿结束集"), {
    target: { value: "37" },
  });
  rerender(
    <ReviewScope script={{ ...script, current: "id30" }} apply={apply} />,
  );
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "带入提示词" }));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith(
    expect.stringMatching(/第 19 集至第 37 集.*交接.*持有.*操作/),
  );
});
it("多集范围在问题和历史预览中都指向正确的分集，不沿用阅读位置", () => {
  for (const text of [
    "核对第1、9集",
    "比较第 1 集到第 9 集",
    "第1～9集",
    "对照第1集和第9集",
    "Episodes 1–9",
    "EP9 & EP10",
  ]) {
    expect(linkedEpisodeID(text, episodes, "id19")).toBeUndefined();
  }
  expect(linkedEpisodeID("请看 Episode 9 的关系", episodes, "id19")).toBe(
    "id9",
  );
  const text = "对照第1～9集，回看第19、21集以及 Episode 60。";
  const { container } = render(<EpisodePrompt text={text} script={script} />);
  expect(container.textContent).toBe(text);
  expect(
    screen.getAllByRole("button").map((b) => b.getAttribute("aria-label")),
  ).toEqual([1, 9, 19, 21, 60].map((n) => "查看当前剧本第 " + n + " 集正文"));
});

it("草稿关联显示正式集数，可以回看或解除阅读关联，失效的分集不展示", () => {
  const read = jest.fn(),
    detach = jest.fn();
  const { rerender } = render(
    <DraftEpisode script={{ ...script, read, detach }} id="id19" />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "查看本次引用的第 19 集正文" }),
  );
  expect(read).toHaveBeenCalledWith("id19");
  fireEvent.click(screen.getByRole("button", { name: "解除本次分集关联" }));
  expect(detach).toHaveBeenCalledTimes(1);
  rerender(<DraftEpisode script={script} id="id19" />);
  expect(screen.queryByRole("button", { name: "解除本次分集关联" })).toBeNull();
  rerender(<DraftEpisode script={script} id="stale" />);
  expect(screen.queryByRole("button")).toBeNull();
});
