import { cleanup, fireEvent, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import {
  resetTestMocks,
  mockFn,
  mockedFunction,
} from "../../../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { render } =
  require("../../../../../feedback") as typeof import("../../../../../feedback");
const { PlatformTeamInvitations } =
  require("@/app/platform/teams/_components/platform-team-invitations") as typeof import("@/app/platform/teams/_components/platform-team-invitations");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("重新打开详情能读取历史邀请，并经平台路径按当前版本撤销", async () => {
  mockedFunction(request).mockResolvedValue({
    items: [
      {
        id: "invite",
        email: "history@example.com",
        team_role: "member",
        status: "pending",
        revision: "4",
      },
    ],
  });
  const choose = mockFn();
  render(
    <PlatformTeamInvitations teamID="team" reload={0} onAction={choose} />,
  );
  await screen.findByText(/history@example.com/);
  expect(request).toHaveBeenCalledWith(
    "/api/platform/teams/team/invitations",
    expect.objectContaining({ method: "GET" }),
  );
  fireEvent.click(screen.getByText("撤销邀请"));
  await choose.mock.calls[0][0].run(
    "撤销历史邀请",
    new AbortController().signal,
    "key",
  );
  expect(request).toHaveBeenLastCalledWith(
    "/api/platform/teams/team/invitations/invite/revoke",
    expect.objectContaining({
      data: { expected_revision: "4", reason: "撤销历史邀请" },
    }),
  );
});
