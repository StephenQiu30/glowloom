import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "@jest/globals";
import { CreationComposerSkeleton } from "@/components/generation/composer-skeleton";
import { ApplicationLoading } from "@/components/layout/application-state";

describe("首页与编辑器加载骨架屏", () => {
  it("首页加载骨架使用共享内容框，并保留两栏工作台栅格", () => {
    const { container } = render(
      <ApplicationLoading
        layout="home"
        screen="home"
        sidebarOpen
        message="正在加载首页…"
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("正在加载首页…");
    const home = container.querySelector(
      '.product-main .workspace-page[data-page="home"] .home-page',
    );
    expect(home).toBeTruthy();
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
