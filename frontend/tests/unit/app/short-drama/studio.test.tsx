import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const context = (() => ({
  actor: "actor-a",
  space: "space-a",
  writable: true,
}))();

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: context.actor } }),
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    selected: {
      id: context.space,
      kind: "team",
      name: "远山计划",
      writable: context.writable,
      read_only_reason: context.writable ? undefined : "archived",
    },
    pending: false,
  }),
}));

jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => mockFn(),
}));

jest.doMock("@/components/projects/asset-create-project", () => ({
  AssetCreateProject: () => <div role="dialog" aria-label="新建短剧项目" />,
}));

jest.doMock("@/components/assets/asset-canvas-list", () => ({
  AssetCanvasList: () => null,
}));

const { ShortDramaStudio } =
  require("@/app/short-drama/studio") as typeof import("@/app/short-drama/studio");

beforeEach(() => {
  context.actor = "actor-a";
  context.space = "space-a";
  context.writable = true;
});
afterEach(cleanup);

it("团队归档后保留短剧浏览入口，关闭创作与上传", () => {
  context.writable = false;
  render(<ShortDramaStudio />);
  expect(screen.getByText("远山计划 · 只读")).toBeTruthy();
  expect(screen.getByText(/团队已归档/)).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "浏览团队短剧" }).getAttribute("href"),
  ).toBe("/assets?view=short_drama");
  expect(screen.queryByRole("tablist", { name: "短剧创作方式" })).toBeNull();
  expect(screen.queryByRole("button", { name: "短剧画布" })).toBeNull();
});

it("四种创作模式就地切换，画布保留独立入口", () => {
  render(<ShortDramaStudio />);
  const modes = within(screen.getByRole("tablist", { name: "短剧创作方式" }));
  expect(modes.getAllByRole("tab")).toHaveLength(4);
  expect(
    screen.getByRole("tab", { name: "剧本创作" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(modes.getByRole("tab", { name: "电商短剧" })).toBeTruthy();
  const shortcuts = screen.getByRole("region", { name: "亮点功能" });
  fireEvent.click(within(shortcuts).getByRole("button", { name: /上传剧本/ }));
  expect(
    screen.getByRole("tab", { name: "上传剧本" }).getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "短剧画布" }));
  expect(screen.getByRole("dialog", { name: "新建短剧项目" })).toBeTruthy();
});

it.each(["actor", "space"] as const)(
  "切换%s后清空短剧创作输入并关闭旧身份的创建弹窗",
  async (field) => {
    const view = render(<ShortDramaStudio />);
    const editor = await screen.findByRole("textbox", { name: "剧本创作要求" });
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        getData: (kind: string) =>
          kind === "text/plain" ? "私人创作要求" : "",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始创作" }));
    const confirm = screen.getByRole("dialog", {
      name: "不选风格，继续创建项目？",
    });
    fireEvent.click(within(confirm).getByRole("button", { name: "继续创建" }));
    expect(screen.getByRole("dialog", { name: "新建短剧项目" })).toBeTruthy();

    context[field] = `${field}-b`;
    view.rerender(<ShortDramaStudio />);
    expect(screen.queryByRole("dialog", { name: "新建短剧项目" })).toBeNull();
    expect(
      (await screen.findByRole("textbox", { name: "剧本创作要求" }))
        .textContent,
    ).toBe("");
    expect(
      screen.getByRole("button", { name: "开始创作" }).hasAttribute("disabled"),
    ).toBe(true);
  },
);
