import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import {
  mockFn,
  resetTestMocks,
  stubGlobal,
  restoreGlobals,
} from "../../../test-mocks";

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
    restoreGlobals();
  });

  it("窄屏保留刷新和赠送，可从更多操作进入积分分析或更正扣费", async () => {
    stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: mockFn(),
      removeEventListener: mockFn(),
    }));
    renderBilling();
    await screen.findByRole("table", { name: "用户积分账户" });
    expect(screen.getByRole("button", { name: "刷新账务" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "赠送积分" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "积分分析" })).toBeNull();
    expect(screen.queryByRole("button", { name: "更正扣费" })).toBeNull();
    const more = screen.getByRole("button", { name: "更多账务操作" });
    fireEvent.keyDown(more, {
      key: "Enter",
    });
    expect(
      (await screen.findByRole("menuitem", { name: "积分分析" })).getAttribute(
        "href",
      ),
    ).toBe("/admin/analytics?view=credits");
    fireEvent.click(screen.getByRole("menuitem", { name: "更正扣费" }));
    expect(
      await screen.findByRole("dialog", { name: "更正扣费" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(more));
    expect(issueAiCreditGrant).not.toHaveBeenCalled();
  });

  it("通过 Sonner 消息提示展示赠送积分到账回执，不在页面内插入内联提示框", async () => {
    previewCreditGrant.mockResolvedValue({ key: "grant-key-1" });
    issueAiCreditGrant.mockResolvedValue(issuedOrder);

    const { container } = renderBilling();
    await screen.findByRole("table", { name: "用户积分账户" });
    expect(screen.queryByText("用户积分账户")).toBeNull();
    expect(screen.queryByText(/全部用户 · 截至/)).toBeNull();
    expect(
      screen.queryByText("f8edb776-2785-4241-a728-7256f67dcb5c"),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "积分分析" }).getAttribute("href"),
    ).toBe("/admin/analytics?view=credits");

    fireEvent.click(screen.getByRole("button", { name: "赠送积分" }));
    await screen.findByRole("option", {
      name: "Stephen · 个人 · stephen@example.com",
    });
    fireEvent.change(screen.getByRole("combobox", { name: "发放对象" }), {
      target: { value: recipient.scope_id },
    });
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
    await screen.findByRole("table", { name: "用户积分账户" });

    fireEvent.click(screen.getByRole("button", { name: "赠送积分" }));
    await screen.findByRole("option", {
      name: "Stephen · 个人 · stephen@example.com",
    });
    fireEvent.change(screen.getByRole("combobox", { name: "发放对象" }), {
      target: { value: recipient.scope_id },
    });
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
