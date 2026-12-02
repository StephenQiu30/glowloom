import { cleanup, fireEvent, screen, within } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const loginMock = mockFn();

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => null,
}));

jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => loginMock,
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({ selected: null, pending: false }),
}));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { ToolsDirectory } =
  require("@/app/ai-tools/_components/tools-directory") as typeof import("@/app/ai-tools/_components/tools-directory");

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

it("renders Jimeng-style hero, category pills, visual cards, and switches categories cleanly", async () => {
  render(<ToolsDirectory />);
  expect(
    screen.getByRole("heading", { level: 1, name: "创作所需 一应俱全" }),
  ).toBeTruthy();

  const tablist = screen.getByRole("tablist", { name: "分类" });
  expect(within(tablist).getByRole("tab", { name: "全部" })).toBeTruthy();
  expect(within(tablist).getByRole("tab", { name: "精选" })).toBeTruthy();
  expect(within(tablist).getByRole("tab", { name: "视频" })).toBeTruthy();
  expect(within(tablist).getByRole("tab", { name: "图片" })).toBeTruthy();
  expect(within(tablist).getByRole("tab", { name: "镜头与动态" })).toBeTruthy();

  expect(within(tablist).getByRole("tab", { name: "营销与商品" })).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "精选" })).getAllByRole(
      "listitem",
    ),
  ).toHaveLength(6);
  expect(
    screen.getByRole("link", { name: "营销工作室" }).getAttribute("href"),
  ).toBe("/marketing-studio");
  expect(screen.getByText("视频复刻")).toBeTruthy();
  expect(screen.getByText("New")).toBeTruthy();

  const link = screen.getByRole("link", { name: "3D渲染插件" });
  expect(link.getAttribute("href")).toBe("/ai-tools/3d-render-plugin");

  fireEvent.click(screen.getByRole("button", { name: "3D导演台" }));
  expect(loginMock).toHaveBeenCalledTimes(1);

  fireEvent.click(within(tablist).getByRole("tab", { name: "视频" }));
  expect(await screen.findByRole("region", { name: "视频" })).toBeTruthy();
});
