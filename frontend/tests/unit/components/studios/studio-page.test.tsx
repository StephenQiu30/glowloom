import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

const context = { scope: "space-a" };
const login = jest.fn();
jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => null,
}));
jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({ selected: { id: context.scope } }),
}));
jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => login,
}));
jest.doMock("@/components/layout/page-layout", () => ({
  PageLayout: ({ children }: { children: ReactNode }) => children,
}));

const { StudioPage } =
  require("@/components/studios/studio-page") as typeof import("@/components/studios/studio-page");

beforeEach(() => {
  context.scope = "space-a";
  login.mockClear();
});
afterEach(cleanup);

it.each([
  ["motion", "聊聊你的动效创意", "10s"],
  ["marketing", "聊聊你的营销创意", "15s"],
] as const)(
  "%s 使用共享富文本且不开放生成，换空间后清空草稿",
  async (kind, title, duration) => {
    const page = render(<StudioPage kind={kind} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(title);
    const editor = await screen.findByRole("textbox", { name: "提示词" });
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(editor.classList.contains("inline-prompt-editor")).toBe(true);
    expect(screen.getByRole("combobox", { name: "时长" }).textContent).toBe(
      duration,
    );
    expect(
      screen.getByRole("link", { name: "查看资产" }).getAttribute("href"),
    ).toBe(`/assets?view=${kind}`);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        getData: (type: string) =>
          type === "text/plain" ? "私有创作想法" : "",
      },
    });
    expect(editor.textContent).toBe("私有创作想法");
    expect(
      screen.getByRole("button", { name: "生成" }).hasAttribute("disabled"),
    ).toBe(true);

    context.scope = "space-b";
    page.rerender(<StudioPage kind={kind} />);
    expect(
      (await screen.findByRole("textbox", { name: "提示词" })).textContent,
    ).toBe("");
  },
);

it("选中动效参考风格后更新入口，访客添加素材须登录", () => {
  render(<StudioPage kind="motion" />);
  fireEvent.click(screen.getByRole("button", { name: "选择参考风格" }));
  const dialog = screen.getByRole("dialog", { name: "选择参考风格" });
  fireEvent.click(within(dialog).getByRole("button", { name: "幻境光效" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByRole("button", { name: "选择参考风格：幻境光效" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "参考内容" }));
  expect(login).toHaveBeenCalledTimes(1);
});

it("营销保留商品及角色入口、空模板状态和未开放的工具提示", () => {
  render(<StudioPage kind="marketing" />);
  for (const name of ["商品", "角色"]) {
    fireEvent.click(screen.getByRole("button", { name }));
  }
  expect(login).toHaveBeenCalledTimes(2);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "营销海报" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(screen.getByText("暂无营销海报模板")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "视频复刻" }));
  expect(
    within(screen.getByRole("dialog", { name: "视频复刻" })).getByText(
      /暂未开放/,
    ),
  ).toBeTruthy();
});

it("营销模板先预览，确认后才切换参考风格", () => {
  render(<StudioPage kind="marketing" />);
  fireEvent.click(screen.getByRole("button", { name: "香氛广告" }));
  const preview = screen.getByRole("dialog", { name: "香氛广告" });
  fireEvent.click(within(preview).getByRole("button", { name: "应用风格" }));
  expect(
    screen.getByRole("button", { name: "选择参考风格：香氛广告" }),
  ).toBeTruthy();
});

it("动效封面可预览，快捷使用直接选中风格", () => {
  render(<StudioPage kind="motion" />);
  fireEvent.click(screen.getByRole("button", { name: "幻境光效" }));
  const preview = screen.getByRole("dialog", { name: "幻境光效" });
  fireEvent.click(within(preview).getByRole("button", { name: "应用风格" }));
  expect(
    screen.getByRole("button", { name: "选择参考风格：幻境光效" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "使用幻境光效" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
