import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { BillingOutcomeView } from "@/components/billing/billing-outcome";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);
it("仅在派单和全额释放均已确认时展示未发出", () => {
  const outcome: API.BillingOutcome = {
    reason: "not_sent",
    charge_state: "released",
    reserved_micros: 4000000,
    charged_micros: 0,
    released_micros: 4000000,
    delivery_state: "unrecoverable",
    reconciliation_required: false,
    evidence_present: false,
  };
  const { rerender } = render(<BillingOutcomeView outcome={outcome} credits />);
  expect(screen.getByText("预留已释放 · 生成请求未发出")).toBeTruthy();
  for (const change of [
    { charge_state: "pending" },
    { reason: "reservation_released" },
    { delivery_state: "pending" },
    { reconciliation_required: true },
    { evidence_present: true },
    { charged_micros: 1 },
    { released_micros: 0 },
    { reserved_micros: undefined, released_micros: undefined },
  ]) {
    rerender(
      <BillingOutcomeView outcome={{ ...outcome, ...change }} credits />,
    );
    expect(screen.queryByText(/未发出/)).toBeNull();
  }
});

it("separates paid charge from pending supplier evidence and restores only original task", () => {
  const recover = mockFn();
  render(
    <BillingOutcomeView
      outcome={{
        charge_state: "settled",
        charged_micros: 19,
        provider_settlement_state: "pending",
        delivery_state: "recoverable",
        regenerate: "blocked",
        reconciliation_required: true,
      }}
      onRecover={recover}
    />,
  );
  expect(screen.getByText(/实扣：¥0.000019/)).toBeTruthy();
  expect(screen.getByText(/费用仍需核查/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "继续取回原任务" }));
  expect(recover).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/退款完成/)).toBeNull();
});
it("never infers refund from a failed or unreadable settlement", () => {
  render(<BillingOutcomeView />);
  expect(screen.getByText(/费用状态待核验/)).toBeTruthy();
  expect(screen.queryByText(/¥0/)).toBeNull();
});
