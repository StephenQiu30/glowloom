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

it("logs in before entering the director and updates the URL when changing tool category", async () => {
  const { rerender } = render(<ToolsDirectory />);
  const tablist = screen.getByRole("tablist", { name: "分类" });
  expect(
    screen.getByRole("link", { name: "营销工作室" }).getAttribute("href"),
  ).toBe("/marketing-studio");

  const link = screen.getByRole("link", { name: "3D渲染插件" });
  expect(link.getAttribute("href")).toBe("/ai-tools/3d-render-plugin");

  fireEvent.click(screen.getByRole("button", { name: "3D导演台" }));
  expect(loginMock).toHaveBeenCalledTimes(1);

  fireEvent.mouseDown(within(tablist).getByRole("tab", { name: "视频" }), {
    button: 0,
  });
  rerender(<ToolsDirectory />);
  await screen.findByRole("region", { name: "视频" });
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
