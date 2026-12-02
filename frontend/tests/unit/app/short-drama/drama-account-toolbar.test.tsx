import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
}));

const { DramaAccountToolbar } =
  require("@/app/short-drama/drama-account-toolbar") as typeof import("@/app/short-drama/drama-account-toolbar");

afterEach(cleanup);

it("工作区变窄时收起顶栏链接，写入时使用禁用的按钮", () => {
  const props = { scopeID: "personal", compact: false, locked: false };
  const view = render(<DramaAccountToolbar {...props} />);
  expect(
    screen.getByRole("link", { name: "积分超市" }).getAttribute("href"),
  ).toBe("/billing/recharge");
  expect(
    screen.getByRole("link", { name: "会员中心" }).getAttribute("href"),
  ).toBe("/billing/membership");
  view.rerender(<DramaAccountToolbar {...props} locked />);
  expect(
    (screen.getByRole("button", { name: "积分超市" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  view.rerender(<DramaAccountToolbar {...props} compact />);
  expect(screen.queryByRole("link", { name: "积分超市" })).toBeNull();
});
