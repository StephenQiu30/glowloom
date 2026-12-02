import { cleanup, fireEvent, screen, within } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const loginMock = mockFn();

jest.doMock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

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
  window.history.replaceState(null, "", "/ai-tools");
  jest.clearAllMocks();
});

it("renders Jimeng-style hero, category pills, visual cards, and switches categories cleanly", async () => {
  const { rerender } = render(<ToolsDirectory />);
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

  fireEvent.mouseDown(within(tablist).getByRole("tab", { name: "视频" }), {
    button: 0,
  });
  rerender(<ToolsDirectory />);
  const videos = await screen.findByRole("region", { name: "视频" });
  expect(within(videos).queryByRole("heading", { name: "视频" })).toBeNull();
  expect(screen.queryByRole("region", { name: "图片" })).toBeNull();
  expect(new URL(window.location.href).searchParams.get("category")).toBe(
    "视频",
  );
});

it("opens plugin details from the requested category with a focusable return target", () => {
  window.history.replaceState(null, "", "?category=镜头与动态");
  render(<ToolsDirectory />);
  const link = screen.getByRole("link", { name: "3D渲染插件" });
  expect(link.id).toBe("ai-tool-3d-render-plugin");
  expect(
    new URL(link.getAttribute("href")!, window.location.href).searchParams.get(
      "category",
    ),
  ).toBe("镜头与动态");
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe(
    "镜头与动态",
  );
});

it("uses the complete catalog when a linked category is unknown", () => {
  window.history.replaceState(null, "", "?category=invalid");
  render(<ToolsDirectory />);
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("全部");
  expect(screen.getByRole("heading", { name: "图片" })).toBeTruthy();
});
