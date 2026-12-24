import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { userBatchAction } =
  require("@/components/governance/batch-actions") as typeof import("@/components/governance/batch-actions");
const { teamBatchAction } =
  require("@/app/admin/teams/_components/team-batch-actions") as typeof import("@/app/admin/teams/_components/team-batch-actions");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  resetTestMocks();
});
const row = {
  id: "target",
  display_name: "Target",
  email: "target@example.invalid",
  revision: "3",
  status: "active",
} as API.PlatformUserView;
const signal = new AbortController().signal;
it("按服务端权限跳过当前账号和待交接账号，不逐条读取", async () => {
  const action = userBatchAction("delete", "self");
  expect(
    (await action.prepare({ ...row, id: "self" }, signal, false)).skip,
  ).toContain("当前");
  expect(
    (
      await action.prepare(
        { ...row, batch_blocked: { delete: "deletion_duties" } },
        signal,
        false,
      )
    ).skip,
  ).toContain("交接");
  expect(request).not.toHaveBeenCalled();
});
it.each(["enable", "disable", "delete", "revoke_sessions"] as const)(
  "用户 %s 每批一个请求",
  async (kind) => {
    const action = userBatchAction(kind, "self");
    const entries = await Promise.all(
      ["a", "b"].map(async (id) => {
        const p = await action.prepare(
          { ...row, id, batch_actions: [kind] },
          signal,
          false,
        );
        expect(p.skip).toBeUndefined();
        return {
          id,
          row: p.row,
          label: id,
          status: "ready" as const,
          message: "",
          requestId: "key-" + id,
        };
      }),
    );
    expect(request).not.toHaveBeenCalled();
    await action.execute(entries, "", signal, action.password ? "proof" : "");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "/api/platform/users/batch",
      expect.objectContaining({
        method: "POST",
        data: {
          action: kind,
          ...(action.password ? { password: "proof" } : {}),
          targets: ["a", "b"].map((id) => ({
            id,
            expected_revision: "3",
            request_id: "key-" + id,
          })),
        },
      }),
    );
    mockedFunction(request).mockClear();
    await action.recover!(entries, signal);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "/api/platform/users/batch-receipts",
      expect.objectContaining({
        data: expect.objectContaining({ action: kind }),
      }),
    );
  },
);
it.each(["suspend", "restore"] as const)(
  "团队 %s 每批一个请求",
  async (kind) => {
    const action = teamBatchAction(kind);
    const entries = await Promise.all(
      ["a", "b"].map(async (id) => {
        const p = await action.prepare(
          {
            id,
            name: id,
            revision: "2",
            batch_actions: [kind],
          } as API.PlatformTeam,
          signal,
          false,
        );
        expect(p.skip).toBeUndefined();
        return {
          id,
          row: p.row,
          label: id,
          status: "ready" as const,
          message: "",
          requestId: "key-" + id,
        };
      }),
    );
    expect(request).not.toHaveBeenCalled();
    await action.execute(entries, "admin reason", signal, "proof");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "/api/platform/teams/batch",
      expect.objectContaining({
        method: "POST",
        data: {
          action: kind,
          reason: "admin reason",
          password: "proof",
          targets: ["a", "b"].map((id) => ({
            id,
            expected_revision: "2",
            request_id: "key-" + id,
          })),
        },
      }),
    );
  },
);
