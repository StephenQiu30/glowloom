import { afterEach, expect, it } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  BookProgress,
  BookReviewList,
  TaskHistory,
} from "@/app/short-drama/book-assets-dialog";
import type { EpisodeResult } from "@/app/short-drama/book-assets";

afterEach(cleanup);
function pending(...titles: string[]) {
  return titles.map((title, i) => ({
    title,
    node: String(i),
    reason: "缺少依据" as const,
  }));
}
it("解析时仅显示本次进度和待处理数量，展开后查看统计、卡名与会话", () => {
  const first = {
    no: 1,
    cards: 20,
    linked: 17,
    created: 0,
    review: pending("门卡", "钱包"),
    sid: "session",
    canvas: "board",
  };
  const progress = (rows: EpisodeResult[]) => (
    <BookProgress pid="pid" rows={rows} prior={17} total={60} />
  );
  const { rerender } = render(progress([first]));
  expect(screen.getByRole("status").textContent).toContain("1 / 60 集");
  expect(
    screen.getByRole("progressbar").getAttribute("aria-valuetext"),
  ).toContain("1 / 60 集");
  const details = screen.getByRole("button", { name: /2 张待核对/ });
  expect(details.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("门卡")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(details);
  expect(screen.getByText("门卡")).toBeTruthy();
  expect(screen.getByText(/已有 17 集/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "查看第 1 集会话" })).toBeTruthy();
  rerender(
    progress([
      first,
      { ...first, no: 2, linked: 0, error: "连接中断", review: [] },
    ]),
  );
  expect(details.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("连接中断")).toBeTruthy();
  fireEvent.click(details);
  expect(details.textContent).toContain("1 集未完成");
  expect(screen.queryByText("连接中断")).toBeNull();
});

it("续跑前的引用不计入本次进度，正常完成的分集仅在明细显示一次", () => {
  const { rerender } = render(
    <BookProgress pid="pid" rows={[]} prior={17} total={60} />,
  );
  expect(screen.getByRole("status").textContent).toContain("0 / 60 集");
  fireEvent.click(screen.getByRole("button", { name: "解析详情" }));
  expect(screen.getByText(/已有 17 集/)).toBeTruthy();
  const row = {
    no: 2,
    cards: 5,
    linked: 3,
    created: 1,
    review: [],
    sid: "s",
    canvas: "c",
  };
  rerender(<BookProgress pid="pid" rows={[row]} prior={17} total={60} />);
  expect(screen.getByRole("status").textContent).toContain("1 / 60 集");
  expect(
    screen.getByRole("link", { name: "查看第 2 集会话" }).getAttribute("href"),
  ).toBe("/short-drama/pid?tab=assets&session=s&canvas=c");
  expect(screen.queryByRole("region", { name: "核对清单" })).toBeNull();
});

it("用真实卡数汇总待核对清单，标题中的顿号不拆卡，失败集置顶", () => {
  const row: EpisodeResult = {
    no: 3,
    cards: 5,
    linked: 2,
    created: 1,
    review: pending("星图、航线及账单", "终端"),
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
  ).toEqual(row.review.map(({ title, reason }) => title + reason));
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
  expect(screen.getByText("第 11 集 · 已解析，关联待核对")).toBeTruthy();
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
  expect(screen.getByText(/1 集引用未核实/)).toBeTruthy();
  expect(screen.queryByText(/第 20 集/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /任务明细/ }));
  expect(screen.getByText(/1 集已有引用，共 10 次/)).toBeTruthy();
  const task = (no: number) =>
    within(screen.getByRole("listitem", { name: `第 ${no} 集任务` }));
  expect(task(20).getByText("12 张卡 · 10 条引用")).toBeTruthy();
  expect(task(21).getByText("12 张卡 · 引用未核实")).toBeTruthy();
  expect(task(22).getByText("12 张卡 · 0 条引用")).toBeTruthy();
});

it("重开任务明细可按集查未通过原文核对的卡片，未读到回执的集数单独显示", () => {
  const row = {
    sid: "s",
    canvas: "c",
    status: "已写卡",
    currentReferences: 1,
    cards: 3,
  };
  render(
    <TaskHistory
      pid="p"
      tasks={[
        { ...row, no: 1, review: pending("手杖、腰带", "长衫") },
        { ...row, no: 2, review: [] },
        { ...row, no: 3 },
        { ...row, no: 4, cards: 0, status: "处理中" },
      ]}
    />,
  );
  const toggle = screen.getByRole("button", { name: /任务明细/ });
  expect(toggle.textContent).toContain("2 张待核对");
  fireEvent.click(toggle);
  expect(screen.getByText(/1 集卡片未核实/)).toBeTruthy();
  const list = screen.getByRole("list", { name: "第 1 集待核对卡片" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(within(list).getByText("手杖、腰带")).toBeTruthy();
  const search = screen.getByRole("searchbox", {
    name: "筛选分集或待核对卡片",
  });
  fireEvent.change(search, { target: { value: "腰带" } });
  expect(screen.queryByRole("listitem", { name: "第 2 集任务" })).toBeNull();
  expect(screen.getByText("手杖、腰带")).toBeTruthy();
  fireEvent.change(search, { target: { value: "3" } });
  expect(screen.queryByText("手杖、腰带")).toBeNull();
  expect(screen.getByText(/第 3 集 .*卡片未核实/)).toBeTruthy();
  expect(screen.queryByRole("list", { name: "第 2 集待核对卡片" })).toBeNull();
});

it("无需展开详情即可获知余额不足和未完成分集的处理方式", () => {
  render(
    <BookProgress
      pid="pid"
      rows={[
        {
          no: 10,
          cards: 0,
          linked: 0,
          created: 0,
          review: [],
          error: "积分不足",
          failureCode: "insufficient_funds",
        },
      ]}
      prior={0}
      total={60}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("积分不足");
  expect(screen.getByRole("alert").textContent).toContain("未完成");
});

it("余额不足时分集仅列简短状态，积分总览另开页且保留每集会话", () => {
  const row = {
    sid: "s",
    canvas: "c",
    cards: 0,
    linked: 0,
    review: [],
    created: 0,
    error: "可用积分不足，请先核对付款账户的余额，再重试未完成的分集。",
    failureCode: "insufficient_funds",
    retryRun: "run",
  };
  render(
    <BookProgress
      pid="p"
      rows={[
        { ...row, no: 1 },
        { ...row, no: 11 },
      ]}
      prior={0}
      total={60}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /2 集未完成/ }));
  expect(screen.getAllByText(/未完成的分集/)).toHaveLength(1);
  expect(screen.getByText("第 1 集 · 积分不足")).toBeTruthy();
  expect(screen.getByText("第 11 集 · 积分不足")).toBeTruthy();
  expect(
    screen.getAllByRole("link", { name: /查看第 .* 集会话/ }),
  ).toHaveLength(2);
  const billing = screen.getByRole("link", { name: "查看积分" });
  expect(billing.getAttribute("href")).toBe("/billing");
  expect(billing.getAttribute("target")).toBe("_blank");
  expect(billing.getAttribute("rel")).toContain("noreferrer");
});

it("重新核对后展示一次余额提示，后来成功的任务不保留旧警告", () => {
  const task = {
    no: 1,
    sid: "s",
    canvas: "c",
    cards: 0,
    status: "可用积分不足，请核对余额后重试。",
    failureCode: "insufficient_funds",
  };
  const { rerender } = render(<TaskHistory pid="p" tasks={[task]} />);
  expect(screen.getByRole("alert").textContent).toContain("积分不足");
  fireEvent.click(screen.getByRole("button", { name: /任务明细/ }));
  expect(screen.getByText("第 1 集 · 积分不足")).toBeTruthy();
  rerender(
    <TaskHistory
      pid="p"
      tasks={[{ ...task, failureCode: undefined, cards: 4, status: "已写卡" }]}
    />,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("link", { name: "查看积分" })).toBeNull();
});

it.each(["解析完成", "重开"])(
  "%s时只列出匹配的待核对卡，按集查询仍保留完整清单和已完成会话",
  (mode) => {
    const records = [
      {
        no: 9,
        review: [
          {
            node: "wrist",
            title: "Jay’s wrist terminal",
            reason: "设备归属" as const,
          },
          ...pending("长浴袍"),
        ],
        linked: 2,
        cards: 4,
        created: 2,
        currentReferences: 2,
        canvas: "c9",
        sid: "s9",
        status: "已写卡",
      },
      {
        no: 19,
        review: pending("WRISTBAND", "雨伞"),
        linked: 1,
        cards: 3,
        created: 1,
        currentReferences: 1,
        canvas: "c19",
        sid: "s19",
        status: "已写卡",
      },
      {
        no: 20,
        review: [],
        linked: 1,
        cards: 2,
        created: 0,
        currentReferences: 1,
        canvas: "c20",
        sid: "s20",
        status: "已写卡",
      },
    ];
    render(
      mode === "解析完成" ? (
        <BookProgress pid="pid" rows={records} prior={0} total={3} />
      ) : (
        <TaskHistory pid="pid" tasks={records} />
      ),
    );
    const toggle = screen.getByRole("button", { name: /4 张待核对/ });
    fireEvent.click(toggle);
    const input = screen.getByRole("searchbox", {
      name: "筛选分集或待核对卡片",
    });
    const find = (value: string) =>
      fireEvent.change(input, { target: { value } });
    find("归属");
    expect(screen.getByText("匹配 1 集 · 1 张卡")).toBeTruthy();
    const disclosure = screen.getByRole("button", {
      name: /Jay’s wrist terminal.*设备归属/,
    });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/使用或接听/)).toBeTruthy();
    expect(screen.queryByText("长浴袍")).toBeNull();
    find("长浴袍");
    expect(screen.queryByText(/使用或接听/)).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /长浴袍.*缺少依据/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    find(" wrist ");
    expect(screen.getByText("Jay’s wrist terminal")).toBeTruthy();
    expect(screen.getByText("WRISTBAND")).toBeTruthy();
    expect(screen.queryByText("长浴袍")).toBeNull();
    expect(screen.getByText("匹配 2 集 · 2 张卡")).toBeTruthy();
    expect(screen.getAllByText(/1 张匹配/)).toHaveLength(2);
    expect(screen.queryByText("雨伞")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(toggle.textContent).toContain("4 张待核对");
    find("Jay's");
    expect(screen.getByText("Jay’s wrist terminal")).toBeTruthy();
    expect(screen.queryByText("WRISTBAND")).toBeNull();
    find("第 ０９ 集");
    expect(screen.getByText("长浴袍")).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(
      screen
        .getByRole("link", { name: "查看第 9 集会话" })
        .getAttribute("href"),
    ).toBe("/short-drama/pid?tab=assets&session=s9&canvas=c9");
    find("20");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "查看第 20 集会话" })).toBeTruthy();
    find("找不到");
    expect(screen.getByText(/未找到匹配/)).toBeTruthy();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    find("");
    expect(screen.getAllByRole("link")).toHaveLength(3);
    expect(screen.getByText("雨伞")).toBeTruthy();
  },
);

it("任务详情按未完成、待核对、已核清筛选，展开后才出现本集核过的原句", () => {
  const source = "He checks the flight key.";
  const rows: EpisodeResult[] = [
    {
      no: 1,
      cards: 2,
      created: 1,
      linked: 1,
      review: [
        {
          title: "flight key",
          node: "k",
          reason: "道具归属",
          evidence: source,
        },
      ],
    },
    {
      no: 2,
      cards: 0,
      created: 0,
      linked: 0,
      review: [],
      failureCode: "domain_contract_mismatch",
      error: "模型没有返回完整的卡片 JSON，未写入画布。",
    },
    { no: 3, cards: 1, created: 1, linked: 1, review: [] },
  ];
  render(<BookProgress rows={rows} total={3} prior={0} pid="p" />);
  fireEvent.click(screen.getByRole("button", { name: /1 集未完成/ }));
  expect(screen.queryByText(/JSON/)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /待核对/ }));
  expect(screen.queryByText(/第 2 集/)).toBeNull();
  expect(screen.queryByText(source)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /flight key/ }));
  expect(screen.getByText(source)).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /已核清/ }));
  expect(screen.queryByText("flight key")).toBeNull();
  expect(screen.getByText(/第 3 集/)).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /未完成/ }));
  expect(screen.getByText(/第 2 集/)).toBeTruthy();
  expect(screen.queryByText(/第 3 集/)).toBeNull();
});

it("把阅读线索与经过服务端核验的证据区分，展开待核对卡才显示原文", () => {
  const clue = "Mira sees Ana pick up her phone.";
  render(
    <BookProgress
      rows={[
        {
          no: 1,
          cards: 2,
          created: 1,
          linked: 1,
          review: [{ title: "phone", node: "p", reason: "设备归属", clue }],
        },
      ]}
      total={1}
      prior={0}
      pid="p"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /1 张待核对/ }));
  expect(screen.queryByText(clue)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /phone/ }));
  expect(screen.getByText("原文线索 · 仅供核对")).toBeTruthy();
  expect(screen.getByText(clue)).toBeTruthy();
  expect(screen.queryByLabelText("本集原文")).toBeNull();
});

it("同集重名候选逐张标号，原句只在展开后显示且不替用户认定物主", () => {
  const passages = ["Lee holds his phone.", "Ana answers her phone."];
  render(
    <BookProgress
      rows={[
        {
          no: 7,
          cards: 2,
          created: 0,
          linked: 0,
          review: ["Phone", "PHONE"].map((title, i) => ({
            title,
            node: String(i),
            reason: "设备归属" as const,
            kind: "prop" as const,
            matches: passages,
          })),
        },
      ]}
      total={1}
      prior={0}
      pid="p"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /2 张待核对/ }));
  expect(screen.getByRole("button", { name: /Phone.*1 ?\/ ?2/ })).toBeTruthy();
  expect(screen.queryByText(passages[0]!)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /PHONE.*2 ?\/ ?2/ }));
  expect(screen.getByText(/2 段原文提到同名设备/)).toBeTruthy();
  expect(screen.queryByLabelText("本集原文")).toBeNull();
  for (const s of passages) expect(screen.getByText(s)).toBeTruthy();
});

it("只在展开跨集车辆泛称后说明物主冲突并给出本集原文", () => {
  const lines = ["The red van slows.", "Ari parks the van."];
  render(
    <BookProgress
      rows={[
        {
          no: 2,
          cards: 1,
          created: 0,
          linked: 0,
          review: [
            {
              node: "v",
              kind: "prop",
              title: "van",
              reason: "区分物主",
              matches: lines,
            },
          ],
        },
      ]}
      total={1}
      prior={0}
      pid="p"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /1 张待核对/ }));
  expect(screen.queryByText(lines[0]!)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /van.*区分物主/ }));
  expect(screen.getByText(/不同人物的同类车辆/)).toBeTruthy();
  expect(screen.getByText(/2 段原文提到同类车辆/)).toBeTruthy();
  for (const line of lines) expect(screen.getByText(line)).toBeTruthy();
  expect(screen.queryByLabelText("本集原文")).toBeNull();
});
