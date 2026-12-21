import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { mockFn } from "../../../test-mocks";

const inspect = mockFn();
const correct = mockFn();
const reauthenticate = mockFn();
const onCorrected = mockFn();
const onDenied = mockFn();

jest.doMock("@/api/aiGateway", () => ({
  getAdminCreditSettlement: inspect,
  correctAdminCreditSettlement: correct,
}));
jest.doMock("@/api/identity", () => ({ reauthenticate }));
const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { CreditCorrection } =
  require("@/components/ai-service/credit-correction") as typeof import("@/components/ai-service/credit-correction");

const row: API.CreditSettlement = {
  actor_id: "member",
  payer: "team",
  label: "映光工作室",
  request_id: "6017be5b-ac17-484f-8514-f32740aefb93",
  scope_id: "team-space",
  settled_at: "2026-12-01T08:01:00Z",
  settlement_id: "4517be5b-ac17-484f-8514-f32740aefb94",
  credits: 450,
  can_correct: true,
};

afterEach(() => {
  cleanup();
  jest.resetAllMocks();
});

function lookup(value: string) {
  render(
    <TooltipProvider>
      <CreditCorrection
        disabled={false}
        onCorrected={onCorrected}
        onDenied={onDenied}
      />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "更正扣费" }));
  fireEvent.change(screen.getByLabelText("请求号或结算流水号"), {
    target: { value },
  });
  fireEvent.click(screen.getByRole("button", { name: "核对" }));
}

it("先核对原空间和实扣金额，经复验只提交原单、审核原因和业务凭据", async () => {
  inspect.mockResolvedValue(row);
  correct.mockResolvedValue({
    ...row,
    can_correct: false,
    correction_id: "receipt",
    reason: "原单重复计费",
  });
  reauthenticate.mockResolvedValue(undefined);
  lookup(row.settlement_id);
  expect(await screen.findByText("映光工作室")).toBeTruthy();
  expect(screen.getByText("450 积分")).toBeTruthy();
  expect(correct).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "整单退回" }));
  const modal = within(
    await screen.findByRole("dialog", { name: "确认更正扣费" }),
  );
  fireEvent.change(modal.getByLabelText("操作原因"), {
    target: { value: "原单重复计费" },
  });
  fireEvent.change(modal.getByLabelText("当前密码"), {
    target: { value: "synthetic" },
  });
  fireEvent.click(modal.getByRole("button", { name: "退回 450 积分" }));
  await waitFor(() => expect(onCorrected).toHaveBeenCalledTimes(1));
  expect(reauthenticate).toHaveBeenCalledTimes(1);
  expect(correct).toHaveBeenCalledWith(
    { id: row.request_id },
    { settlement_id: row.settlement_id, reason: "原单重复计费" },
    expect.objectContaining({
      headers: { "Idempotency-Key": expect.any(String) },
    }),
  );
  expect(await screen.findByText("已整单退回")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "整单退回" })).toBeNull();
  expect(onDenied).not.toHaveBeenCalled();
});

it("更换单号立即清空上一次回执，未知历史预算不可自动退回", async () => {
  inspect.mockResolvedValue({ ...row, can_correct: false });
  lookup(row.request_id);
  expect(await screen.findByText("映光工作室")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "整单退回" })).toBeNull();
  fireEvent.change(screen.getByLabelText("请求号或结算流水号"), {
    target: { value: "bad-id" },
  });
  expect(screen.queryByText("映光工作室")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "核对" }));
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(screen.getByText("请输入完整的请求号或结算流水号。")).toBeTruthy();
  expect(correct).not.toHaveBeenCalled();
});
