import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
}));

const { PageToolbar, PageToolbarContext } =
  require("@/components/layout/page-toolbar") as typeof import("@/components/layout/page-toolbar");
const { ProductHeader } =
  require("@/components/layout/product-header") as typeof import("@/components/layout/product-header");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");

afterEach(cleanup);

function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>Filter {count}</button>;
}
function ResponsiveHeader({ mobile }: { mobile: boolean }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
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
        <PageToolbar inHeader>
          <Counter />
        </PageToolbar>
      </PageToolbarContext.Provider>
    </TooltipProvider>
  );
}
it("changing breakpoint preserves the portal host, child state, and visual keyboard order", () => {
  const view = render(<ResponsiveHeader mobile={false} />);
  const counter = screen.getByRole("button", { name: "Filter 0" });
  const host = counter.closest(".product-header-toolbar");
  const common = view.container.querySelector(".product-header-actions")!;
  expect(
    host!.compareDocumentPosition(common) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(counter);
  view.rerender(<ResponsiveHeader mobile />);
  expect(screen.getByRole("button", { name: "Filter 1" })).toBe(counter);
  expect(counter.closest(".product-header-toolbar")).toBe(host);
  expect(
    common.compareDocumentPosition(host!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
it("standalone consumers fall back inline while a pending shell host waits", () => {
  const view = render(
    <PageToolbar inHeader>
      <button>Inline filter</button>
    </PageToolbar>,
  );
  expect(screen.getByRole("button", { name: "Inline filter" })).toBeTruthy();
  view.rerender(
    <PageToolbarContext.Provider value={null}>
      <PageToolbar inHeader>
        <button>Inline filter</button>
      </PageToolbar>
    </PageToolbarContext.Provider>,
  );
  expect(screen.queryByRole("button", { name: "Inline filter" })).toBeNull();
});

it("全部管理页导航进入共享顶栏，正文只保留页面内容", async () => {
  const { AdminHeading, AdminWorkspace } =
    await import("@/components/governance/admin-layout");
  const host = document.createElement("header");
  document.body.appendChild(host);
  try {
    const view = render(
      <PageToolbarContext.Provider value={host}>
        <AdminWorkspace active="models">
          <AdminHeading title="AI 服务" />
          <AdminHeading title="接入详情">
            <button>刷新详情</button>
          </AdminHeading>
          <p>服务管理内容</p>
        </AdminWorkspace>
      </PageToolbarContext.Provider>,
    );
    const nav = screen.getByRole("navigation", { name: "管理页面" });
    expect(host.contains(nav)).toBe(true);
    expect(view.container.querySelector(".admin-workspace nav")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "AI 服务" })
        .getAttribute("aria-current"),
    ).toBe("page");
    const redundantTitle = screen.getByRole("heading", {
      name: "AI 服务",
      level: 1,
    });
    expect(redundantTitle.classList.contains("sr-only")).toBe(true);
    expect(redundantTitle.closest("header")).toBeNull();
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
