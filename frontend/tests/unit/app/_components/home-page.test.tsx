import {
  cleanup,
  fireEvent,
  render as renderUI,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import {
  mockFn,
  mockedFunction,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

const router = (() => ({ push: mockFn(), replace: mockFn() }))();

jest.doMock("@/lib/request", () => {
  const actual =
    jest.requireActual<typeof import("@/lib/request")>("@/lib/request");
  return { ...actual, request: mockFn() };
});

jest.doMock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => router,
}));

const { ApplicationLayout } =
  require("@/components/layout/application-layout") as typeof import("@/components/layout/application-layout");
const { SessionProvider } =
  require("@/components/auth/session") as typeof import("@/components/auth/session");
const { HomePage } =
  require("@/app/_components/home-page") as typeof import("@/app/_components/home-page");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const { ReferenceAssetsPage: AssetsPage } =
  require("@/app/assets/_components/assets-page") as typeof import("@/app/assets/_components/assets-page");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");

beforeEach(() => {
  stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  jest.clearAllMocks();
  mockedFunction(request)
    .mockReset()
    .mockRejectedValue(new RequestError("session_invalid", 401));
});
afterEach(() => {
  cleanup();
  restoreGlobals();
});
it("游客可浏览首页，提交时打开登录弹窗，关闭和切换模式均保留创作草稿", async () => {
  render(
    <TooltipProvider>
      <HomePage />
    </TooltipProvider>,
  );
  const prompt = await screen.findByLabelText("创作提示词");
  expect(screen.getByRole("button", { name: "开始生成" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.paste(prompt, {
    clipboardData: { files: [], getData: () => "保留这份创作想法" },
  });
  fireEvent.click(screen.getByRole("button", { name: "开始生成" }));
  expect(screen.getByRole("dialog", { name: "欢迎登录织光" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "暂不登录，继续浏览" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByLabelText("创作提示词").textContent).toBe(
    "保留这份创作想法",
  );
  fireEvent.click(screen.getByRole("radio", { name: "画布" }));
  const conversationInput = await screen.findByLabelText(
    "对话创作输入",
    undefined,
    { timeout: 3000 },
  );
  expect(conversationInput.textContent).toBe("");
  await waitFor(() =>
    expect(screen.getByRole("radio", { name: "生成" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("radio", { name: "生成" }));
  expect((await screen.findByLabelText("创作提示词")).textContent).toBe(
    "保留这份创作想法",
  );
  expect(router.replace).not.toHaveBeenCalled();
  expect(
    mockedFunction(request).mock.calls.every(
      ([path]) => String(path) === "/api/session",
    ),
  ).toBe(true);
});
it("会话服务不可用时仍可浏览公共灵感，未登录的素材库只展示登录引导且不读取私人素材", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("unavailable", 503),
  );
  const home = render(
    <TooltipProvider>
      <HomePage />
    </TooltipProvider>,
  );
  await screen.findByLabelText("创作提示词");
  expect(screen.getByRole("heading", { name: "创作精选" })).toBeTruthy();
  home.unmount();
  mockedFunction(request).mockRejectedValue(
    new RequestError("session_invalid", 401),
  );
  render(
    <TooltipProvider>
      <AssetsPage />
    </TooltipProvider>,
  );
  await screen.findByText("登录查看你的素材");
  expect(router.replace).not.toHaveBeenCalled();
  expect(
    mockedFunction(request).mock.calls.every(
      ([path]) => String(path) === "/api/session",
    ),
  ).toBe(true);
});

it("创作工作台使用原生 SpotlightCard 容器包裹卡片，不产生多余内边距或空占位块", async () => {
  mockedFunction(request).mockRejectedValue(
    new RequestError("session_invalid", 401),
  );
  const { container } = render(<HomePage />);
  await screen.findByRole("heading", { name: "创作工作台" });

  const items = container.querySelectorAll(".home-destination-links > li");
  expect(items.length).toBeGreaterThan(0);
  for (const item of items) {
    const spotlight = item.firstElementChild as HTMLElement | null;
    expect(spotlight).not.toBeNull();
    expect(spotlight!.tagName).toBe("DIV");
    expect(spotlight!.classList.contains("p-0")).toBe(true);
    expect(spotlight!.classList.contains("rounded-2xl")).toBe(true);
    expect(spotlight!.classList.contains("p-8")).toBe(false);
    expect(spotlight!.classList.contains("rounded-3xl")).toBe(false);
    expect(spotlight!.querySelector("a.home-destination-link")).not.toBeNull();
  }
});

function render(ui: React.ReactNode) {
  return renderUI(
    <TooltipProvider>
      <ApplicationLayout>{ui}</ApplicationLayout>
    </TooltipProvider>,
    {
      wrapper: SessionProvider,
    },
  );
}
