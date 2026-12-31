import { afterEach, expect, it } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  BookReviewList,
  TaskHistory,
} from "@/app/short-drama/book-assets-dialog";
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

it("引用核对超时不计作零条，已核实为零的集数仍展示零条", () => {
  const row = { sid: "s", canvas: "b", cards: 12, status: "已写卡" };
  render(
    <TaskHistory
      pid="pid"
      tasks={[
        { ...row, no: 20, currentReferences: 10 },
        { ...row, no: 21, status: "暂时无法核实" },
        { ...row, no: 22, status: "待入库", currentReferences: 0 },
      ]}
    />,
  );
  expect(
    screen.getByText(/其中 1 集已有引用，共 10 次.*另有 1 集的引用未核实/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "查看任务明细" }));
  expect(screen.getByText(/第 20 集 .*10 条引用/)).toBeTruthy();
  expect(screen.getByText(/第 21 集 .*引用未核实/)).toBeTruthy();
  expect(screen.getByText(/第 22 集 .* 0 条引用/)).toBeTruthy();
});
