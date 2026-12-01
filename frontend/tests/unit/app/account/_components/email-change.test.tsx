import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../../test-mocks";

const mocks = (() => ({
  replace: mockFn(),
  clear: mockFn().mockResolvedValue(undefined),
}))();

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

jest.doMock("next/navigation", () => ({ useRouter: () => mocks }));

jest.doMock("@/components/auth/session", () => ({
  clearPrivateSession: mocks.clear,
}));

const { render } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const { EmailChange } =
  require("@/app/account/_components/email-change") as typeof import("@/app/account/_components/email-change");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("两个邮箱必须分别验证，完成后清除秘密并要求重新登录", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  mockedFunction(request).mockImplementation(async (url) =>
    url === "/api/me/email-change"
      ? { operation_id: id, retry_after_seconds: 60 }
      : undefined,
  );
  render(<EmailChange revision="7" onConflict={mockFn()} />);
  fireEvent.change(screen.getByLabelText("新邮箱"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "password" },
  });
  fireEvent.click(screen.getByText("验证密码并申请更换"));
  await screen.findByLabelText("原邮箱验证码");
  expect(screen.getByText("完成更换并退出登录")).toHaveProperty(
    "disabled",
    true,
  );
  for (const side of ["原邮箱验证码", "新邮箱验证码"]) {
    fireEvent.change(screen.getByLabelText(side), {
      target: { value: "123456" },
    });
    const form = screen.getByLabelText(side).closest("form")!;
    fireEvent.submit(form);
    await waitFor(() =>
      expect(screen.getByLabelText(side)).toHaveProperty("disabled", true),
    );
  }
  fireEvent.click(screen.getByText("完成更换并退出登录"));
  await waitFor(() =>
    expect(mocks.replace).toHaveBeenCalledWith("/login?email_changed=1"),
  );
  expect(request).toHaveBeenCalledWith(
    `/api/me/email-change/${id}/complete`,
    expect.objectContaining({ data: { expected_revision: "7" } }),
  );
});
