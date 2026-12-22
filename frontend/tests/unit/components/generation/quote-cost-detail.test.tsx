import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QuoteCostDetail } from "@/components/generation/quote-cost-detail";
import { GenerationCredits } from "@/components/generation/generation-credits";

import { afterEach, expect, it } from "@jest/globals";

afterEach(cleanup);
it("announces the estimate once while the shared busy icon is decorative", () => {
  render(<GenerationCredits preview={{ status: "loading" }} />);
  const status = screen.getByRole("status", { name: "正在估算积分" });
  expect(
    status.querySelector('[data-slot="spinner"]')?.getAttribute("aria-hidden"),
  ).toBe("true");
  expect(screen.getAllByRole("status")).toHaveLength(1);
});
it("shows the generation preview and confirmation maximum together", async () => {
  render(
    <GenerationCredits
      preview={{
        status: "ready",
        estimate: {
          credits: "25",
          maximum_credits: "75",
          kind: "estimate",
          basis: "video_tokens",
          quantity: "108000",
        },
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "预计消耗 25 积分，最多扣 75 积分",
    }),
  );
  expect(await screen.findByText("最多扣 75 积分")).toBeTruthy();
  expect(screen.getByText("计量 108000 视频 Token")).toBeTruthy();
});

it("shows the server credit estimate and keeps billing rules collapsed", () => {
  render(
    <QuoteCostDetail
      amount={1}
      detail={{
        amount_kind: "reservation",
        price_version_no: 3,
        unit: "per_image",
        unit_price_micros: 1,
        quantity: 1,
        outputs: 1,
        currency: "CNY",
        estimated_credits: 1,
      }}
    />,
  );
  expect(screen.getByText("预计消耗 1 积分")).toBeTruthy();
  expect(screen.queryByText(/¥0.000001/)).toBeNull();
  const detail = screen.getByRole("button", { name: "费用说明" });
  expect(detail.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText(/预留金额仅供参考，最终按实际用量结算/)).toBeNull();
  fireEvent.click(detail);
  expect(screen.getByText(/¥0.000001/)).toBeTruthy();
  expect(screen.getByText(/预留金额仅供参考，最终按实际用量结算/)).toBeTruthy();
  expect(screen.getByText("每张图片")).toBeTruthy();
});
it("keeps missing and unit-only amounts unknown rather than free", () => {
  const { rerender } = render(
    <QuoteCostDetail
      preview={{ amount_kind: "unknown", confirmable: false }}
    />,
  );
  expect(screen.getByText("费用待确认")).toBeTruthy();
  expect(screen.queryByText(/¥0/)).toBeNull();
  rerender(
    <QuoteCostDetail
      preview={{
        amount_kind: "unit_only",
        confirmable: false,
        unit: "per_image",
        currency: "CNY",
      }}
    />,
  );
  expect(screen.getByText("费用待确认")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /确认/ })).toBeNull();
});

it("shows a monetary reservation when the quote has no valid credit estimate", () => {
  render(
    <QuoteCostDetail amount={250_000} detail={{ estimated_credits: 1.5 }} />,
  );
  expect(screen.getByText("预计预留 ¥0.25")).toBeTruthy();
  expect(screen.queryByText(/积分/)).toBeNull();
  expect(screen.queryByText(/价格版本|预留金额不代表/)).toBeNull();
});

it("distinguishes an explicit zero quote from an unknown amount", () => {
  render(<QuoteCostDetail amount={0} detail={{ estimated_credits: 0 }} />);
  expect(screen.getByText("预计消耗 0 积分")).toBeTruthy();
  expect(screen.queryByText("费用待确认")).toBeNull();
});

it("shows exact fractional credits and the approved cap", () => {
  render(
    <QuoteCostDetail
      amount={120000}
      detail={{
        estimated_credits: 2,
        exact_credits: "1.2",
        max_charge_credits: "1.2",
      }}
    />,
  );
  expect(screen.getByText("预计消耗 1.2 积分")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "费用说明" }));
  expect(screen.getByText(/最多扣 1.2 积分/)).toBeTruthy();
});
it("shows the supplier's 60 second unit without labeling it as a per-second price", () => {
  render(
    <QuoteCostDetail
      amount={2000000}
      detail={{
        unit: "per_second",
        unit_quantity: 60,
        unit_price_micros: 1000000,
        quantity: 120,
        exact_credits: "20",
        max_charge_credits: "20",
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "费用说明" }));
  expect(screen.getByText("每60秒")).toBeTruthy();
  expect(screen.queryByText("每秒")).toBeNull();
});

it("shows only the spending cap when original audio duration is unknown", () => {
  render(
    <QuoteCostDetail
      amount={2000000}
      detail={{
        pricing_strategy: "original_duration_v1",
        exact_credits: "20",
        max_charge_credits: "20",
      }}
    />,
  );
  expect(screen.getByText("最多扣 20 积分")).toBeTruthy();
  expect(screen.queryByText(/预计消耗/)).toBeNull();
});

it("shows the video Token estimate and the independently confirmed cap", () => {
  render(
    <QuoteCostDetail
      amount={10_000_000}
      detail={{
        unit: "per_million_video_tokens",
        estimated_tokens: 86_400,
        actual_tokens: 93_600,
        estimated_credits: 87,
        exact_credits: "87",
        max_charge_credits: "100",
      }}
    />,
  );
  expect(screen.getByText("预计消耗 87 积分")).toBeTruthy();
  expect(screen.getByText("本次最多扣 100 积分")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "费用说明" }));
  expect(screen.getByText("每百万视频 Token")).toBeTruthy();
  expect(screen.getByText("93600")).toBeTruthy();
  expect(screen.queryByText(/最终按实际用量结算/)).toBeNull();
});

it("labels the image authorization cap as the maximum debit", () => {
  render(
    <QuoteCostDetail
      amount={10_000_000}
      detail={{
        unit: "per_image",
        amount_kind: "maximum",
        exact_credits: "100",
        max_charge_credits: "100",
      }}
    />,
  );
  expect(screen.getByText("最多扣 100 积分")).toBeTruthy();
  expect(screen.queryByText("预计消耗 100 积分")).toBeNull();
});

it("shows one primary amount when the video estimate is the debit cap", () => {
  render(
    <QuoteCostDetail
      amount={2_500_000}
      detail={{
        unit: "per_million_video_tokens",
        estimated_tokens: 108_000,
        estimated_credits: 25,
        exact_credits: "25",
        max_charge_credits: "25",
      }}
    />,
  );
  expect(screen.getByText("预计消耗 25 积分")).toBeTruthy();
  expect(screen.queryByText("本次最多扣 25 积分")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "费用说明" }));
  expect(screen.queryByText(/预计预留/)).toBeNull();
  expect(screen.getByText(/本次最多扣 25 积分，按实际用量结算/)).toBeTruthy();
});

it("shows the estimate and usage settlement when the estimate is not a debit cap", () => {
  render(
    <QuoteCostDetail
      amount={2_500_000}
      detail={{
        unit: "per_million_video_tokens",
        estimated_credits: 25,
        exact_credits: "25",
        amount_kind: "actual_usage",
      }}
    />,
  );
  expect(screen.getByText("预计消耗 25 积分")).toBeTruthy();
  expect(screen.getByText("按实际用量扣费")).toBeTruthy();
  expect(screen.queryByText(/最多扣/)).toBeNull();
});

it("distinguishes the initial hold from the confirmed spending cap in compact quotes", () => {
  const detail = {
    amount_kind: "actual_usage",
    exact_credits: "50",
    estimated_credits: 50,
    reserved_credits: "50",
    authorized_credits: "51",
  };
  const { rerender } = render(
    <QuoteCostDetail amount={5000000} detail={detail} summaryOnly />,
  );
  expect(screen.getByText("本次预占 50 积分，最多扣 51 积分")).toBeTruthy();
  rerender(
    <QuoteCostDetail
      amount={5000000}
      detail={{ ...detail, authorized_credits: "50" }}
      summaryOnly
    />,
  );
  expect(screen.getByText(/不超预占额/)).toBeTruthy();
  rerender(
    <QuoteCostDetail
      amount={5000000}
      detail={{ ...detail, authorized_credits: "49" }}
      summaryOnly
    />,
  );
  expect(screen.getByText("费用待确认")).toBeTruthy();
});

it("shows the reviewed image rate, layer limit and billable references", () => {
  render(
    <QuoteCostDetail
      amount={1100000}
      detail={{
        amount_kind: "actual_usage",
        exact_credits: "11",
        reserved_credits: "11",
        authorized_credits: "11",
        unit: "per_image",
        max_outputs: 8,
        sale_unit_cny: "0.13",
        reference_unit_cny: "0.05",
        reference_image_count: 1,
        free_reference_images: 0,
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "费用说明" }));
  expect(screen.getByText("单价（元）")).toBeTruthy();
  expect(screen.getByText("0.13")).toBeTruthy();
  expect(screen.getByText("最多输出张数")).toBeTruthy();
  expect(screen.getByText("8")).toBeTruthy();
  expect(screen.getByText("参考图单价（元/张）")).toBeTruthy();
  expect(screen.getByText("0.05")).toBeTruthy();
});
