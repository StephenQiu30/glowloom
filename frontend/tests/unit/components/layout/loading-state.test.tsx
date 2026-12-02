import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "@jest/globals";
import { CreationComposerSkeleton } from "@/components/generation/composer-skeleton";
import { PageLoading } from "@/components/layout/loading-state";

describe("首页与编辑器加载骨架屏", () => {
  it("渲染自包含边距与两栏工作台栅格，避免异步样式缺失导致铺满塌陷", () => {
    const { container } = render(
      <PageLoading layout="home" message="正在加载首页…" />,
    );
    expect(screen.getByRole("status").textContent).toBe("正在加载首页…");
    const home = container.querySelector(".home-page");
    expect(home).toBeTruthy();
    expect(home?.className).toContain("px-(--layout-content-x)");
    expect(home?.querySelector(".creation-hero")?.className).toContain(
      "max-w-(--home-hero-width)",
    );
    expect(home?.querySelector(".home-destination-grid")?.className).toContain(
      "grid",
    );
    expect(home?.querySelector(".home-destination-links")?.className).toContain(
      "grid-cols-2",
    );
    expect(home?.querySelector(".resource-card-grid")).toBeTruthy();
  });

  it("创作编辑器骨架在懒加载时提供可访问的状态提示与完整工具栏占位", () => {
    render(<CreationComposerSkeleton label="正在加载创作编辑器" />);
    const status = screen.getByRole("status", { name: "正在加载创作编辑器" });
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.className).toContain("rounded-3xl");
  });
});
