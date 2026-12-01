import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn(), replace: mockFn() }),
}));

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { AuthView } =
  require("@/components/auth/auth-view") as typeof import("@/components/auth/auth-view");
const { AppToaster: Toaster } =
  require("@/components/shared-ui/toaster") as typeof import("@/components/shared-ui/toaster");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  toast.dismiss();
  cleanup();
});
it("登录失败通过全局提示展示，保留输入且不插入错误框", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("invalid_credentials", 401),
  );
  const { container } = render(
    <>
      <Toaster />
      <AuthView mode="login" embedded />
    </>,
  );
  fireEvent.change(screen.getByLabelText("邮箱"), {
    target: { value: "test@example.com" },
  });
  fireEvent.change(screen.getByLabelText("密码", { exact: true }), {
    target: { value: "password8" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  await waitFor(() =>
    expect(document.querySelector("[data-sonner-toast]")).not.toBeNull(),
  );
  expect(container.querySelector('[data-slot="alert"]')).toBeNull();
  expect(screen.getByLabelText("邮箱")).toHaveProperty(
    "value",
    "test@example.com",
  );
  expect(screen.getByLabelText("密码", { exact: true })).toHaveProperty(
    "value",
    "password8",
  );
});

it("关闭校验提示后再次提交，仍提示并聚焦无效字段", async () => {
  mockedFunction(request).mockReset();
  render(
    <>
      <Toaster />
      <AuthView mode="login" embedded />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  await screen.findByRole("button", { name: "关闭提示" });
  fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByLabelText("邮箱")),
  );
  await screen.findByRole("button", { name: "关闭提示" });
  expect(request).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      document.querySelectorAll(
        '[data-sonner-toast]:not([data-removed="true"])',
      ),
    ).toHaveLength(1),
  );
});
