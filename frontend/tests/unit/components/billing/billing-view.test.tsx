import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

jest.doMock("next/navigation", () => ({
  useSelectedLayoutSegment: () => "recharge",
}));
jest.doMock("@/components/ui/chart", () => ({
  ChartContainer: () => null,
}));

const { BillingView } =
  require("@/components/billing/billing-view") as typeof import("@/components/billing/billing-view");
const { default: BillingLayout } =
  require("@/app/billing/layout") as typeof import("@/app/billing/layout");
const { PageToolbarContext } =
  require("@/components/layout/page-toolbar") as typeof import("@/components/layout/page-toolbar");

afterEach(cleanup);

it("积分服务未开放不把原型数字或零余额作为账号事实", () => {
  render(<BillingView />);
  expect(
    screen
      .getByRole("heading", { level: 1, name: "积分总览" })
      .classList.contains("sr-only"),
  ).toBe(true);
  expect(screen.getAllByLabelText(/暂不可查询/)).toHaveLength(4);
  expect(screen.queryByText("120")).toBeNull();
  expect(screen.queryByText("0")).toBeNull();
  expect(screen.queryByRole("img", { name: "各类余额均为零" })).toBeNull();
});

it("余额全部为零时仍展示环形图，缺失余额时不显示零余额环", () => {
  const wallet = {
    enabled: true,
    general_credits: "0",
    restricted_credits: "0",
    held_credits: "0.00",
  };
  const view = render(<BillingView wallet={wallet} />);
  expect(
    screen.getByRole("img", { name: "各类余额均为零" }).textContent?.trim(),
  ).toBe("0");
  view.rerender(
    <BillingView wallet={{ ...wallet, held_credits: undefined }} />,
  );
  expect(screen.queryByRole("img", { name: "各类余额均为零" })).toBeNull();
});

it("账务导航只挂载到共享顶栏，并标记当前路由", () => {
  const header = document.createElement("header");
  const { container } = render(
    <PageToolbarContext.Provider value={header}>
      <BillingLayout>
        <BillingView section="recharge" />
      </BillingLayout>
    </PageToolbarContext.Provider>,
  );
  expect(container.querySelector("nav")).toBeNull();
  expect(header.querySelectorAll("nav a")).toHaveLength(4);
  expect(
    header.querySelector('[aria-current="page"]')?.getAttribute("href"),
  ).toBe("/billing/recharge");
});

it.each(["membership", "recharge"] as const)(
  "%s 没有伪造可购买套餐或支付动作",
  (section) => {
    render(<BillingView section={section} />);
    expect(screen.queryByRole("button", { name: "暂未开放" })).toBeNull();
    expect(
      screen.getByRole("heading", {
        name:
          section === "membership" ? "会员计划暂未开放" : "在线充值暂未开放",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "返回积分总览" }).getAttribute("href"),
    ).toBe("/billing");
  },
);

it("shows authorized exact balances and keeps restricted credits separate", () => {
  render(
    <BillingView
      wallet={{
        enabled: true,
        payer: "team",
        general_credits: "12.34567",
        restricted_credits: "2.1",
        held_credits: "1.2",
        redeemed_today: "0.7",
      }}
    />,
  );
  const balance = screen
    .getByRole("heading", { name: "余额构成" })
    .closest('[data-slot="card"]') as HTMLElement;
  expect(screen.getAllByText("12.34567")).toHaveLength(1);
  expect(screen.getAllByText("1.2")).toHaveLength(1);
  expect(within(balance).getByText("0.7")).toBeTruthy();
  expect(within(balance).getByText("1.2")).toBeTruthy();
  expect(within(balance).getByText("限模型积分")).toBeTruthy();
  expect(within(balance).getByText("2.1")).toBeTruthy();
});

it("团队成员能核对本人可用额度与累计用量，无法读取全员流水", () => {
  const wallet = {
    enabled: true,
    payer: "team",
    general_credits: "350",
    member: {
      available: "350",
      ceiling: "800",
      held: "0",
      paused: false,
      spent: "450",
    },
    history_available: false,
    entries: [{ id: "example", kind: "grant", credits: "100" }],
  };
  const view = render(<BillingView wallet={wallet} />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("heading", { name: "我可用的积分" })).toBeTruthy();
  for (const amount of ["350", "450", "800"])
    expect(screen.getByText(amount)).toBeTruthy();
  expect(screen.queryByText("团队可用积分")).toBeNull();
  view.rerender(<BillingView wallet={wallet} section="transactions" />);
  expect(
    screen.getByRole("heading", { name: "团队流水仅向所有者和管理员开放" }),
  ).toBeTruthy();
  expect(screen.queryByText("+100 积分")).toBeNull();
});

it("网关流水区分冻结、实扣、解冻与入账，并保留发生时间", () => {
  const events = [
    { kind: "grant", credits: "100" },
    { kind: "freeze", credits: "-20" },
    { kind: "settle", credits: "-8" },
    { kind: "release", credits: "12" },
    { kind: "redeem", credits: "0.00" },
  ];
  render(
    <BillingView
      section="transactions"
      wallet={{
        enabled: true,
        history_available: true,
        entries: events.map((entry) => ({
          ...entry,
          id: entry.kind,
          created_at: "2026-11-23T02:42:00Z",
          source: "workbench",
          model_key: "candidate-00000000-0000-4000-8000-000000000001",
        })),
      }}
    />,
  );
  for (const amount of [
    "+100 积分",
    "冻结 20 积分",
    "−8 积分",
    "释放 12 积分",
    "0 积分",
  ]) {
    expect(screen.getByText(amount)).toBeTruthy();
  }
  expect(screen.queryByText(/candidate-/)).toBeNull();
  expect(document.querySelector("time")?.textContent).toMatch(
    /11[-/]23.*\d{2}:42/,
  );
});

it("个人账单展示原任务的当前结算，待核对的额度仍显示为预占", () => {
  render(
    <BillingView
      section="transactions"
      wallet={{
        enabled: true,
        payer: "personal",
        history_available: true,
        entries: [
          {
            id: "event-id",
            operation_id: "request-id",
            kind: "freeze",
            source: "creation",
            capability: "video.generate",
            credits: "-75",
            request_charge: {
              state: "unknown",
              reserved: "75",
              charged: "0",
              released: "0",
              held: "75",
            },
          },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "查看视频生成明细" }));
  const detail = within(screen.getByRole("dialog", { name: "消费明细" }));
  expect(detail.getByText("费用待核对")).toBeTruthy();
  expect(detail.getAllByText("75 积分")).toHaveLength(2);
  expect(detail.queryByText("其中补扣")).toBeNull();
  expect(detail.getByText("request-id")).toBeTruthy();
});

it.each([
  ["26", "0", "1 积分"],
  ["25", "0", null],
  ["24", "1", null],
])("已结算实扣 %s 积分时仅展示实际补扣", (charged, released, topUp) => {
  render(
    <BillingView
      section="transactions"
      wallet={{
        enabled: true,
        payer: "personal",
        history_available: true,
        entries: [
          {
            id: "settlement",
            operation_id: "request-id",
            kind: "settle",
            source: "creation",
            capability: "video.generate",
            credits: "-" + charged,
            request_charge: {
              state: "settled",
              reserved: "25",
              charged,
              released,
              held: "0",
            },
          },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "查看视频生成明细" }));
  const detail = within(screen.getByRole("dialog", { name: "消费明细" }));
  const label = detail.queryByText("其中补扣");
  if (topUp) {
    expect(label?.nextElementSibling?.textContent).toBe(topUp);
  } else {
    expect(label).toBeNull();
  }
});
