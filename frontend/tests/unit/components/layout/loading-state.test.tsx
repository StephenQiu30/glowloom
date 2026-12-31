import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, jest } from "@jest/globals";
import { CreationComposerSkeleton } from "@/components/generation/composer-skeleton";
import {
  loadingLayoutForScreen,
  PageLoading,
} from "@/components/layout/loading-state";
import { CollectionContinuation } from "@/components/layout/collection-continuation";
import { ApplicationLoading } from "@/components/layout/application-state";

it("首页和创作编辑器加载时提供可访问的状态提示", () => {
  const view = render(
    <ApplicationLoading
      layout="home"
      screen="home"
      sidebarOpen
      message="正在加载首页…"
    />,
  );
  expect(screen.getByRole("status").textContent).toBe("正在加载首页…");

  const home = view.container.querySelector(".home-page")!;
  expect(home.querySelectorAll(".home-destination-cover")).toHaveLength(4);
  expect(home.querySelectorAll(".work-card .work-cover")).toHaveLength(4);
  expect(home.querySelectorAll(".work-caption")).toHaveLength(4);
  expect(home.querySelector("button, a, input")).toBeNull();

  view.rerender(<CreationComposerSkeleton label="正在加载创作编辑器" />);
  const status = screen.getByRole("status", { name: "正在加载创作编辑器" });
  expect(status.getAttribute("aria-busy")).toBe("true");
});

it("创作配置读取期间保留工具操作，状态提示不包含交互控件", () => {
  render(
    <CreationComposerSkeleton
      label="正在加载创作编辑器"
      headerActions={<button>切换模式</button>}
    />,
  );
  const action = screen.getByRole("button", { name: "切换模式" });
  expect(screen.getByRole("status").contains(action)).toBe(false);
  expect(action.closest('[aria-hidden="true"]')).toBeNull();
});

it("工作室首页和项目对话按路由占位，加载时只播报一次", () => {
  expect(loadingLayoutForScreen("short-drama", "/short-drama")).toBe("studio");
  expect(loadingLayoutForScreen("short-drama", "/short-drama/project")).toBe(
    "conversation",
  );
  const view = render(<PageLoading layout="studio" heading />);
  expect(view.container.querySelector('[data-slot="composer-bar"]')).toBeNull();
  view.rerender(
    <ApplicationLoading
      layout="conversation"
      screen="conversations"
      sidebarOpen
      message="正在读取对话"
    />,
  );
  expect(
    view.container
      .querySelector('[data-page="conversations"]')
      ?.classList.contains("h-full"),
  ).toBe(true);
  expect(screen.getByRole("status").textContent).toBe("正在读取对话");
  expect(
    view.container.querySelectorAll('[data-slot="composer-bar"]'),
  ).toHaveLength(1);
});

it("列表支持手动续载，读取、错误与结束状态互斥", () => {
  const props = {
    cursor: "next",
    loading: false,
    disabled: false,
    onContinue: jest.fn(),
    onRetry: jest.fn(),
  };
  const view = render(<CollectionContinuation {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  expect(props.onContinue).toHaveBeenCalledTimes(1);
  view.rerender(<CollectionContinuation {...props} loading error="网络中断" />);
  expect(screen.getByRole("status").textContent).toBe("正在加载更多记录");
  expect(screen.queryByRole("alert")).toBeNull();
  view.rerender(<CollectionContinuation {...props} error="网络中断" />);
  fireEvent.click(screen.getByRole("button", { name: "重试加载更多" }));
  expect(props.onRetry).toHaveBeenCalledTimes(1);
  view.rerender(<CollectionContinuation {...props} cursor={null} />);
  expect(view.container.childElementCount).toBe(0);
});
