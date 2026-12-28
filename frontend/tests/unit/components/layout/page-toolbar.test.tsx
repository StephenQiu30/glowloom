import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
}));

const {
  HeaderActionsContext,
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

it.each([false, true])("选中行后保留同一行的查询控件（内联 %s）", (local) => {
  function TableTools({ selected }: { selected?: boolean }) {
    return (
      <PageToolsProvider>
        <PageActionToolbar
          local={local}
          label="管理用户"
          selection={selected}
          filters={<input type="search" aria-label="搜索用户" />}
        >
          <button type="button">{selected ? "清除选择" : "新增用户"}</button>
        </PageActionToolbar>
      </PageToolsProvider>
    );
  }
  const { rerender } = render(<TableTools />);
  const search = screen.getByRole("searchbox", { name: "搜索用户" });
  const add = screen.getByRole("button", { name: "新增用户" });
  const bar = search.closest(".product-page-bar");
  expect(bar).not.toBeNull();
  expect(bar).toBe(add.closest(".product-page-bar"));

  fireEvent.change(search, { target: { value: "陈" } });
  rerender(<TableTools selected />);
  const clear = screen.getByRole("button", { name: "清除选择" });
  expect(screen.getByRole("searchbox", { name: "搜索用户" })).toBe(search);
  expect((search as HTMLInputElement).value).toBe("陈");
  expect(clear.closest(".product-page-bar")).toBe(bar);
  expect(
    search.compareDocumentPosition(clear) & Node.DOCUMENT_POSITION_FOLLOWING,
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

it("无页签列表与头像共用顶栏，有页签时查询和操作回到列表", () => {
  function ShellFixture({
    withNav,
    mobile = false,
  }: {
    withNav: boolean | "tabs";
    mobile?: boolean;
  }) {
    const [navHost, setNavHost] = useState<HTMLDivElement | null>(null);
    const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
    return (
      <TooltipProvider>
        <ProductHeader
          toolbarRef={setNavHost}
          actionsRef={setActionsHost}
          isMobile={mobile}
          navigationOpen={false}
          onOpenNavigation={mockFn()}
          onLogin={mockFn()}
          onLogout={mockFn()}
        />
        <PageToolsProvider
          headerList={withNav ? undefined : mobile ? "compact" : "inline"}
        >
          <HeaderActionsContext.Provider value={actionsHost}>
            <PageToolbarContext.Provider value={navHost}>
              {withNav === "tabs" ? (
                <PageFilterTabs>模型与路由</PageFilterTabs>
              ) : (
                withNav && (
                  <PageToolbar portal slot="navigation">
                    <button type="button">一级导航</button>
                  </PageToolbar>
                )
              )}
              <PageActionToolbar
                label="页面操作"
                filters={<input type="search" aria-label="邮箱或显示名" />}
              >
                <button type="button">刷新</button>
              </PageActionToolbar>
            </PageToolbarContext.Provider>
          </HeaderActionsContext.Provider>
        </PageToolsProvider>
      </TooltipProvider>
    );
  }

  const { rerender } = render(<ShellFixture withNav={false} />);
  const header = screen.getByRole("banner");
  const search = screen.getByRole("searchbox", { name: "邮箱或显示名" });
  const refresh = screen.getByRole("button", { name: "刷新" });
  expect(header.contains(search)).toBe(true);
  expect(header.contains(refresh)).toBe(true);
  rerender(<ShellFixture withNav={false} mobile />);
  expect(header.contains(screen.getByRole("searchbox"))).toBe(false);
  expect(header.contains(screen.getByRole("button", { name: "刷新" }))).toBe(
    true,
  );
  rerender(<ShellFixture withNav />);
  const bar = screen.getByRole("searchbox").closest(".product-page-bar");
  expect(bar).not.toBeNull();
  expect(
    screen.getByRole("button", { name: "刷新" }).closest(".product-page-bar"),
  ).toBe(bar);
  expect(
    header.contains(screen.getByRole("button", { name: "一级导航" })),
  ).toBe(true);
  expect(
    header.contains(screen.getByRole("searchbox", { name: "邮箱或显示名" })),
  ).toBe(false);
  expect(
    screen
      .getByRole("searchbox", { name: "邮箱或显示名" })
      .closest(".product-page-bar"),
  ).not.toBeNull();

  rerender(<ShellFixture withNav="tabs" />);
  expect(header.contains(screen.getByText("模型与路由"))).toBe(true);
  expect(
    screen.getByRole("button", { name: "刷新" }).closest(".product-page-bar"),
  ).toBe(bar);
  expect(header.contains(screen.getByRole("searchbox"))).toBe(false);
  rerender(<ShellFixture withNav={false} />);
  expect(header.contains(screen.getByRole("searchbox"))).toBe(true);
  expect(header.contains(screen.getByRole("button", { name: "刷新" }))).toBe(
    true,
  );
});
