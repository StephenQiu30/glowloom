import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "@jest/globals";
import Page from "@/app/ai-tools/3d-render-plugin/page";

afterEach(cleanup);

it.each([
  ["精选", "精选"],
  ["镜头与动态", "镜头与动态"],
  ["视频", ""],
  [undefined, ""],
])(
  "returns to the plugin card from category %s",
  async (category, expected) => {
    render(
      await Page({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({ category }),
      }),
    );
    const link = screen.getByRole<HTMLAnchorElement>("link", {
      name: "返回 AI工具",
    });
    const target = new URL(link.href);
    expect(target.pathname).toBe("/ai-tools");
    expect(target.hash).toBe("#ai-tool-3d-render-plugin");
    expect(target.searchParams.get("category") ?? "").toBe(expected);
  },
);
