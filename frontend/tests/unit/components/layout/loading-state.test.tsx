import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "@jest/globals";
import { CreationComposerSkeleton } from "@/components/generation/composer-skeleton";
import { ApplicationLoading } from "@/components/layout/application-state";

describe("首页与编辑器加载骨架屏", () => {
  it("首页加载骨架复用正文、工作台和精选的布局", () => {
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
    expect(home?.querySelector(".creation-hero")).toBeTruthy();
    expect(
      home?.querySelectorAll(".home-destination-grid .home-destination-link"),
    ).toHaveLength(4);
    expect(
      home?.querySelectorAll(".inspiration-grid .work-cover"),
    ).toHaveLength(4);
  });

  it("创作编辑器骨架在懒加载时提供可访问的状态提示与完整工具栏占位", () => {
    render(<CreationComposerSkeleton label="正在加载创作编辑器" />);
    const status = screen.getByRole("status", { name: "正在加载创作编辑器" });
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.classList.contains("rounded-(--radius-composer)")).toBe(true);
    expect(
      [...status.classList].some((name) => /^border(?:-|$)/.test(name)),
    ).toBe(false);
  });
});
