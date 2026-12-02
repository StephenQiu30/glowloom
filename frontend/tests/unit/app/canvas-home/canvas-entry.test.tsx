import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

const push = mockFn();
jest.doMock("next/navigation", () => ({
  usePathname: () => "/canvas-home",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push }),
}));
jest.doMock("@/lib/request", () => {
  const actual =
    jest.requireActual<typeof import("@/lib/request")>("@/lib/request");
  return {
    ...actual,
    request: mockFn().mockRejectedValue(
      new actual.RequestError("session_invalid", 401),
    ),
  };
});

const { CanvasEntry } =
  require("@/app/canvas-home/_components/canvas-entry") as typeof import("@/app/canvas-home/_components/canvas-entry");
const { SessionProvider } =
  require("@/components/auth/session") as typeof import("@/components/auth/session");
const { ApplicationLayout } =
  require("@/components/layout/application-layout") as typeof import("@/components/layout/application-layout");
const { ProjectCreationProvider } =
  require("@/components/projects/project-creation") as typeof import("@/components/projects/project-creation");
const { request } = require("@/lib/request") as typeof import("@/lib/request");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");

afterEach(() => {
  cleanup();
  restoreGlobals();
});

it("游客从空白卡或编辑后的提示词进入登录，关闭后保留当前草稿", async () => {
  stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  render(
    <SessionProvider>
      <ProjectCreationProvider>
        <TooltipProvider>
          <ApplicationLayout>
            <section aria-label="画布创作入口">
              <CanvasEntry />
            </section>
          </ApplicationLayout>
        </TooltipProvider>
      </ProjectCreationProvider>
    </SessionProvider>,
  );
  const entry = within(
    await screen.findByRole("region", { name: "画布创作入口" }),
  );
  const input = await entry.findByLabelText("对话创作输入");
  const send = entry.getByRole("button", { name: "发送" });
  expect(send).toHaveProperty("disabled", true);
  fireEvent.click(entry.getByRole("button", { name: "新建画布" }));
  expect(
    await screen.findByRole("dialog", { name: "欢迎登录织光" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const message = "用画布规划春日短片的分镜";
  fireEvent.paste(input, {
    clipboardData: { files: [], getData: () => message },
  });
  fireEvent.click(send);
  expect(
    await screen.findByRole("dialog", { name: "欢迎登录织光" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(entry.getByLabelText("对话创作输入").textContent).toBe(message);
  expect(push).not.toHaveBeenCalled();
  expect(
    jest.mocked(request).mock.calls.every(([path]) => path === "/api/session"),
  ).toBe(true);
});
