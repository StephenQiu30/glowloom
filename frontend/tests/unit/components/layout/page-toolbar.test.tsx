import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
}));

const {
  PageToolbar,
  PageToolbarContext,
  PageActionsContext,
  PageActionToolbar,
  PageToolsProvider,
  PageFilterTabs,
} =
  require("@/components/layout/page-toolbar") as typeof import("@/components/layout/page-toolbar");
const { ProductHeader } =
  require("@/components/layout/product-header") as typeof import("@/components/layout/product-header");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");

afterEach(cleanup);

it.each([false, true])("表格查询和管理动作使用各自槽位（内联 %s）", (local) => {
  render(
    <PageToolsProvider>
      <PageActionToolbar
        local={local}
        label="管理用户"
        filters={<input type="search" aria-label="搜索用户" />}
      >
        <button type="button">新增用户</button>
      </PageActionToolbar>
    </PageToolsProvider>,
  );
  const search = screen.getByRole("searchbox", { name: "搜索用户" });
  const add = screen.getByRole("button", { name: "新增用户" });
  const bar = search.closest(".product-page-bar");
  expect(bar).toBe(add.closest(".product-page-bar"));
  expect(search.closest(".product-page-filters")).toBeTruthy();
  expect(add.closest(".product-page-tools")).toBeTruthy();
  expect(
    search.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>Filter {count}</button>;
}
function ResponsiveHeader({ mobile }: { mobile: boolean }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
  const [, setPresentation] = useState<
    import("@/components/layout/page-toolbar").PageActionsRegistration | null
  >(null);
  return (
    <TooltipProvider>
      <ProductHeader
        toolbarRef={setHost}
        isMobile={mobile}
        navigationOpen={false}
        onOpenNavigation={mockFn()}
        onLogin={mockFn()}
        onLogout={mockFn()}
      />
      <PageToolbarContext.Provider value={host}>
        <PageToolbar portal>
          <Counter />
        </PageToolbar>
      </PageToolbarContext.Provider>
      <main>
        <div className="product-page-tools" ref={setActionsHost} />
        <PageActionsContext.Provider
          value={{ target: actionsHost, setPresentation }}
        >
          <PageActionToolbar label="Page controls">
            <Counter />
          </PageActionToolbar>
        </PageActionsContext.Provider>
      </main>
    </TooltipProvider>
  );
}
it("changing breakpoint preserves the portal host, child state, and visual keyboard order", () => {
  const view = render(<ResponsiveHeader mobile={false} />);
  const counter = view.container.querySelector<HTMLButtonElement>(
    ".product-header-toolbar button",
  )!;
  const actions = screen.getByRole("group", { name: "Page controls" });
  const action = actions.querySelector("button")!;
  const actionsHost = action.closest(".product-page-tools");
  expect(action.closest("main")).toBeTruthy();
  expect(action.closest("[role=banner]")).toBeNull();
  const host = counter.closest(".product-header-toolbar");
  const common = view.container.querySelector(".product-header-actions")!;
  expect(
    host!.compareDocumentPosition(common) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(counter);
  fireEvent.click(action);
  view.rerender(<ResponsiveHeader mobile />);
  expect(counter.textContent).toBe("Filter 1");
  expect(action.textContent).toBe("Filter 1");
  expect(screen.getByRole("group", { name: "Page controls" })).toBe(actions);
  expect(action.closest(".product-page-tools")).toBe(actionsHost);
  expect(counter.closest(".product-header-toolbar")).toBe(host);
  expect(
    common.compareDocumentPosition(host!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
it("standalone consumers fall back inline while a pending shell host waits", () => {
  const view = render(
    <PageToolbar portal>
      <button>Inline filter</button>
    </PageToolbar>,
  );
  expect(screen.getByRole("button", { name: "Inline filter" })).toBeTruthy();
  view.rerender(
    <PageToolbarContext.Provider value={null}>
      <PageToolbar portal>
        <button>Inline filter</button>
      </PageToolbar>
    </PageToolbarContext.Provider>,
  );
  expect(screen.queryByRole("button", { name: "Inline filter" })).toBeNull();
});

it("管理工作台不注入跨页管理导航，顶栏槽位交由当前管理服务使用", async () => {
  const { AdminHeaderTitle, AdminHeading, AdminWorkspace } =
    await import("@/components/governance/admin-layout");
  const host = document.createElement("header");
  document.body.appendChild(host);
  try {
    const view = render(
      <PageToolbarContext.Provider value={host}>
        <AdminWorkspace>
          <AdminHeaderTitle title="AI 服务" />
          <AdminHeading title="接入详情">
            <button>刷新详情</button>
          </AdminHeading>
          <p>服务管理内容</p>
        </AdminWorkspace>
      </PageToolbarContext.Provider>,
    );
    expect(screen.queryByRole("navigation", { name: "管理页面" })).toBeNull();
    expect(host.textContent).toContain("AI 服务");
    expect(view.container.querySelector(".admin-workspace nav")).toBeNull();
    const detailTitle = screen.getByRole("heading", {
      name: "接入详情",
      level: 1,
    });
    expect(detailTitle.classList.contains("sr-only")).toBe(false);
    expect(screen.getByRole("button", { name: "刷新详情" })).toBeTruthy();
    expect(screen.getByText("服务管理内容")).toBeTruthy();
  } finally {
    host.remove();
  }
});

it("mounts secondary tabs alongside page actions and removes both on navigation", () => {
  const filtersTarget = document.createElement("div");
  const target = document.createElement("div");
  const { unmount } = render(
    <PageActionsContext.Provider value={{ filtersTarget, target }}>
      <PageFilterTabs>
        <button>资源类型</button>
      </PageFilterTabs>
      <PageActionToolbar>
        <button>管理资源</button>
      </PageActionToolbar>
    </PageActionsContext.Provider>,
  );
  expect(filtersTarget.textContent).toBe("资源类型");
  expect(target.textContent).toBe("管理资源");
  unmount();
  expect(filtersTarget.childElementCount).toBe(0);
  expect(target.childElementCount).toBe(0);
});
