import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { AccountGovernanceLists } =
  require("@/app/admin/users/_components/account-governance-lists") as typeof import("@/app/admin/users/_components/account-governance-lists");
const { GovernanceLists } =
  require("@/components/teams/governance-lists") as typeof import("@/components/teams/governance-lists");
import type { ConfirmAction } from "@/components/governance/confirmation";
const { Confirmation } =
  require("@/components/governance/confirmation") as typeof import("@/components/governance/confirmation");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

function View({ teamID }: { teamID?: string }) {
  const [action, setAction] = useState<ConfirmAction | null>(null);
  return (
    <>
      {teamID ? (
        <GovernanceLists teamID={teamID} reload={0} onAction={setAction} />
      ) : (
        <AccountGovernanceLists reload={0} onAction={setAction} />
      )}
      <Confirmation
        key={action?.title ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        onDone={() => {}}
      />
    </>
  );
}
afterEach(() => {
  cleanup();
  resetTestMocks();
});
it.each([undefined, "team"])(
  "%s 邀请撤销收集5～500字原因并经生成客户端提交",
  async (teamID) => {
    mockedFunction(request).mockImplementation(async (url) =>
      url.endsWith("/invitations") || url.endsWith("/account-invitations")
        ? {
            items: [
              {
                id: "invite",
                email: "member@example.com",
                status: "pending",
                revision: "4",
              },
            ],
          }
        : { items: [] },
    );
    render(<View teamID={teamID} />);
    fireEvent.click(await screen.findByText("撤销"));
    const reason = screen.getByLabelText("操作原因");
    expect(reason.getAttribute("minlength")).toBe("5");
    expect(reason.getAttribute("maxlength")).toBe("500");
    fireEvent.change(reason, { target: { value: "撤销错误邀请" } });
    fireEvent.change(screen.getByLabelText("当前密码"), {
      target: { value: "password" },
    });
    fireEvent.click(screen.getByText("确认操作"));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        teamID
          ? "/api/teams/team/invitations/invite/revoke"
          : "/api/platform/account-invitations/invite/revoke",
        expect.objectContaining({
          data: { expected_revision: "4", reason: "撤销错误邀请" },
        }),
      ),
    );
  },
);
it("重发邀请保留只有版本的合同，不要求原因", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [
      {
        id: "invite",
        email: "member@example.com",
        status: "pending",
        revision: "4",
      },
    ],
  });
  render(<View />);
  fireEvent.click(await screen.findByText("重发"));
  expect(screen.queryByLabelText("操作原因")).toBeNull();
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "password" },
  });
  fireEvent.click(screen.getByText("确认操作"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/platform/account-invitations/invite/resend",
      expect.objectContaining({ data: { expected_revision: "4" } }),
    ),
  );
});
