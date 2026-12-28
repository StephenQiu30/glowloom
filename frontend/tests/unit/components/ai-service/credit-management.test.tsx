import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { mockFn, resetTestMocks } from "../../../test-mocks";

const listAdminCreditAccounts = mockFn();
const searchAiCreditRecipients = mockFn();
const previewCreditGrant = mockFn();
const issueAiCreditGrant = mockFn();

jest.doMock("@/api/aiGateway", () => ({
  ...jest.requireActual<typeof import("@/api/aiGateway")>("@/api/aiGateway"),
  listAdminCreditAccounts,
  searchAiCreditRecipients,
  previewCreditGrant,
  issueAiCreditGrant,
}));

const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { CreditManagement } =
  require("@/components/ai-service/credit-management") as typeof import("@/components/ai-service/credit-management");

const recipient: API.CreditRecipient = {
  kind: "personal",
  label: "Stephen",
  login: "stephen@example.com",
  scope_id: "scope-stephen",
};

const issuedOrder: API.CreditGrantOrder = {
  id: "e96d0283-3909-409b-b041-b3b2d1a21860",
  event_id: "f8cc40c9-0f6b-4837-9fcf-969b2ee13391",
  key: "grant-key-1",
  proposer_id: "admin-1",
  scope_id: "scope-stephen",
  recipient_kind: "personal",
  recipient_label: "Stephen",
  credits: 2,
  reason: "测试发放",
  state: "issued",
  created_at: "2026-12-28T05:08:00Z",
};

function renderBilling() {
  listAdminCreditAccounts.mockResolvedValue({
    as_of: "2026-12-28T05:08:00Z",
    total: 1,
    items: [
      {
        user_id: "u-1",
        label: "Stephen",
        login: "f8edb776-2785-4241-a728-7256f67dcb5c",
        scope_id: "scope-stephen",
        status: "active",
        available: "2",
        held: "16",
        spent: "56",
      },
    ],
  });
  searchAiCreditRecipients.mockResolvedValue([recipient]);

  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CreditManagement actorID="admin-1" />
    </SWRConfig>,
  );
}

describe("CreditManagement grant notifications", () => {
  afterEach(() => {
    cleanup();
    resetTestMocks();
  });

  it("通过 Sonner 消息提示展示赠送积分到账回执，不在页面内插入内联提示框", async () => {
    previewCreditGrant.mockResolvedValue({ key: "grant-key-1" });
    issueAiCreditGrant.mockResolvedValue(issuedOrder);

    const { container } = renderBilling();
    await screen.findByText("用户积分账户");

    fireEvent.click(screen.getByRole("button", { name: "赠送积分" }));
    fireEvent.click(
      await screen.findByText("Stephen · 个人 · stephen@example.com"),
    );
    fireEvent.change(screen.getByLabelText("赠送积分", { selector: "input" }), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("赠送原因"), {
      target: { value: "测试发放" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认发放" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await findFeedback("Stephen 已到账 2 积分");

    const toastEl = document.querySelector<HTMLElement>(
      '[data-sonner-toast]:not([data-removed="true"])',
    );
    expect(toastEl).not.toBeNull();
    expect(toastEl?.textContent).toContain(`发放单 ${issuedOrder.id}`);
    expect(toastEl?.textContent).toContain(`钱包流水 ${issuedOrder.event_id}`);
    expect(container.querySelector('[data-slot="alert"]')).toBeNull();
  });

  it("重复发放点击查看原回执时同样通过 Sonner 提示展示且不插入内联提示框", async () => {
    previewCreditGrant.mockResolvedValue({
      key: "grant-key-2",
      previous: issuedOrder,
    });

    const { container } = renderBilling();
    await screen.findByText("用户积分账户");

    fireEvent.click(screen.getByRole("button", { name: "赠送积分" }));
    fireEvent.click(
      await screen.findByText("Stephen · 个人 · stephen@example.com"),
    );
    fireEvent.change(screen.getByLabelText("赠送积分", { selector: "input" }), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("赠送原因"), {
      target: { value: "测试发放" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认发放" }));

    fireEvent.click(await screen.findByRole("button", { name: "查看原回执" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await findFeedback("Stephen 已到账 2 积分");
    expect(container.querySelector('[data-slot="alert"]')).toBeNull();
  });
});
