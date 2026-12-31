import { afterEach, expect, it } from "@jest/globals";
import { cleanup, render, screen, within } from "@testing-library/react";
import { BookReviewList } from "@/app/short-drama/book-assets-dialog";
import type { EpisodeResult } from "@/app/short-drama/book-assets";

afterEach(cleanup);
it("用真实卡数汇总待核对清单，标题中的顿号不拆卡，失败集置顶", () => {
  const row: EpisodeResult = {
    no: 3,
    cards: 5,
    linked: 2,
    created: 1,
    review: ["星图、航线及账单", "终端"],
    canvas: "board",
    sid: "run",
  };
  render(
    <BookReviewList
      pid="pid"
      rows={[
        row,
        {
          ...row,
          no: 8,
          review: [],
          error: "模型没有返回完整的卡片 JSON，未写入画布。",
          linked: 0,
        },
        { ...row, no: 9, review: [] },
      ]}
    />,
  );
  const issues = screen.getByRole("region", { name: "核对清单" });
  expect(within(issues).getByText("待核对 2 张卡 · 涉及 1 集")).toBeTruthy();
  const names = within(issues).getByRole("list", { name: "第 3 集待核对卡片" });
  expect(
    within(names)
      .getAllByRole("listitem")
      .map((n) => n.textContent),
  ).toEqual(row.review);
  expect(
    within(issues)
      .getAllByRole("link")
      .map((l) => l.getAttribute("aria-label")),
  ).toEqual(["查看第 8 集会话", "查看第 3 集会话"]);
  expect(within(issues).getByText(/模型没有返回完整/)).toBeTruthy();
});
it("没有待核对或失败时不占用空间", () => {
  render(<BookReviewList pid="pid" rows={[]} />);
  expect(screen.queryByRole("region", { name: "核对清单" })).toBeNull();
});
it("将已写卡的关联中断与需要用户确认的任务失败分开标示", () => {
  const row = {
    no: 11,
    cards: 6,
    created: 1,
    review: [],
    rid: "run",
    linked: 0,
    error: "连接中断",
  };
  render(
    <BookReviewList
      pid="pid"
      rows={[
        row,
        { ...row, no: 12, cards: 0, retryRun: "run", error: "执行失败" },
      ]}
    />,
  );
  expect(screen.getByText("第 11 集 · 已写卡，关联待核对")).toBeTruthy();
  expect(screen.getByText("第 12 集 · 任务失败")).toBeTruthy();
});
