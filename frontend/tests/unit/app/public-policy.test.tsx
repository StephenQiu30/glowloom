import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "@jest/globals";
import Privacy from "@/app/privacy/page";
import Terms from "@/app/terms/page";
import { PublicPolicy } from "@/components/legal/public-policy";

afterEach(cleanup);

it("keeps the page title separate from the typeset document and resolves package links", () => {
  render(<Terms />);
  const [title] = screen.getAllByRole("heading", { level: 1 });
  expect(title.classList.contains("typeset-ui")).toBe(true);
  const article = screen.getByRole("article");
  expect(article.classList.contains("typeset")).toBe(true);
  expect(within(article).queryByRole("heading", { level: 1 })).toBeNull();
  expect(within(article).getAllByRole("heading", { level: 2 })).toHaveLength(
    10,
  );
  expect(article.querySelector('a[href="/privacy"]')).toBeTruthy();
  expect(article.querySelector('a[href^="mailto:"]')).toBeTruthy();
});

it("renders the privacy table with shared cells and keeps Markdown emphasis", () => {
  render(<Privacy />);
  const tables = screen.getAllByRole("table");
  expect(tables).toHaveLength(2);
  for (const table of tables) {
    expect(table.dataset.slot).toBe("table");
    expect(within(table).getAllByRole("columnheader").length).toBeGreaterThan(
      1,
    );
  }
  expect(screen.getByRole("article").querySelector("strong")).toBeTruthy();
});

it("does not activate arbitrary URLs, remote images or embedded HTML", () => {
  render(
    <PublicPolicy
      document={{
        title: "测试",
        sha256: "test",
        text: '[外部](https://example.org/) ![图片](https://example.org/a.png) <img src="x">',
      }}
      version="test"
      filename="terms.md"
    />,
  );
  const article = within(screen.getByRole("article"));
  expect(article.queryByRole("link")).toBeNull();
  expect(article.queryByRole("img")).toBeNull();
});
