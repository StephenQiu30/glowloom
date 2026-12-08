import { render, screen } from "@testing-library/react";
import { expect, it } from "@jest/globals";
import { CreationComposerSkeleton } from "@/components/generation/composer-skeleton";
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

  view.rerender(<CreationComposerSkeleton label="正在加载创作编辑器" />);
  const status = screen.getByRole("status", { name: "正在加载创作编辑器" });
  expect(status.getAttribute("aria-busy")).toBe("true");
});
