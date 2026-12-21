import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { mockFn } from "../../../test-mocks";

const refreshSpaces = jest.fn(async () => {});
const accept = mockFn(async () => {});
const refresh = jest.fn(async () => {});
const markHandled = mockFn();

jest.doMock("@/components/auth/session", () => ({
  useSessionUpdate: () => mockFn(),
}));
jest.doMock("@/components/spaces/space-context", () => ({
  refreshSpacePermissions: refreshSpaces,
}));
jest.doMock("@/api/identity", () => ({
  acceptProposal: accept,
  reauthenticate: async () => ({}),
}));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { NotificationApprovals } =
  require("@/components/notifications/notification-approvals") as typeof import("@/components/notifications/notification-approvals");

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

it.each([
  [
    "team_transfer",
    "团队所有权转让",
    "接受后，你将成为“映光工作室”的所有者，原所有者将变为普通成员。",
  ],
  [
    "platform_takeover",
    "团队所有权接管",
    "你将负责“映光工作室”并解除团队冻结。接替他人时，系统先解除你的积分上限和消费暂停，原所有者转为普通成员。原所有者复任时限额不变。累计用量和归档状态均保留。",
  ],
])(
  "%s 接受前显示团队、交接影响，确认后按原提议刷新权限",
  async (kind, label, effect) => {
    render(
      <NotificationApprovals
        approvals={{
          items: [
            {
              id: "handoff",
              team_name: "映光工作室",
              team_id: "first",
              kind,
              revision: "5",
              status: "pending",
            },
          ],
          error: undefined,
          hasMore: false,
          loading: false,
          loadMore: async () => undefined,
          markHandled,
          refresh: async () => {
            await refresh();
            return undefined;
          },
        }}
      />,
    );
    expect(screen.getByText(label + " · 映光工作室")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "接受交接" }));
    expect(screen.getByText(effect)).toBeTruthy();
    expect(accept).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("当前密码"), {
      target: { value: "test-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认操作" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(accept).toHaveBeenCalledWith(
      { id: "handoff" },
      { expected_revision: "5" },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(refreshSpaces).toHaveBeenCalledTimes(1);
    expect(markHandled).toHaveBeenCalledWith("handoff");
  },
);
