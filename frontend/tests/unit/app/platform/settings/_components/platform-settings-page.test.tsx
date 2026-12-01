import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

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

jest.doMock("@/components/auth/session", () => ({
  useSession: () => ({
    actor: { id: "self", platform_role: "platform_admin" },
  }),
}));

const { render } =
  require("../../../../../feedback") as typeof import("../../../../../feedback");
const { PlatformSettingsPage } =
  require("@/app/platform/settings/_components/platform-settings-page") as typeof import("@/app/platform/settings/_components/platform-settings-page");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("设置只在明确密码确认后提交当前版本和原因，不提前改变注册开关", async () => {
  mockedFunction(request).mockImplementation(async (url) =>
    url === "/api/platform/settings"
      ? {
          revision: "12",
          registration_enabled: false,
          team_creation_enabled: true,
        }
      : undefined,
  );
  render(<PlatformSettingsPage />);
  const registration = await screen.findByRole("switch", {
    name: "允许公开注册",
  });
  expect(registration).toHaveProperty("ariaChecked", "false");
  expect(screen.getByRole("button", { name: "保存平台设置" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(registration);
  fireEvent.click(screen.getByRole("button", { name: "保存平台设置" }));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "password" },
  });
  fireEvent.change(screen.getByLabelText("操作原因"), {
    target: { value: "调整注册策略" },
  });
  fireEvent.click(screen.getByText("确认操作"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/platform/settings",
      expect.objectContaining({
        method: "PATCH",
        data: {
          expected_revision: "12",
          reason: "调整注册策略",
          registration_enabled: true,
          team_creation_enabled: true,
        },
      }),
    ),
  );
});
