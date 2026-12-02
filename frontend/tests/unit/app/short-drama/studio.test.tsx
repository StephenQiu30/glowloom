import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const context = (() => ({
  actor: "actor-a",
  space: "space-a",
}))();

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: context.actor } }),
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    selected: { id: context.space, writable: true },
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
});
afterEach(cleanup);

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
