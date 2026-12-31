import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "@jest/globals";
import { Sources } from "@/components/ui/assistant-ui/elements/sources";
import { webSources } from "@/components/conversations/web-sources";

afterEach(cleanup);

it("keeps citations from multiple automatic searches without exposing a search action", () => {
  const event = (citation: string, url: string) =>
    ({
      event_type: "web.sources",
      payload: { sources: [{ citation, url }] },
    }) as API.CommittedEvent;
  const first = event("W12345678", "https://example.org/a");
  render(
    <Sources
      sources={webSources([
        first,
        first,
        event("Wabcde123", "https://example.org/b"),
        event("Wabcdef12", "javascript:alert(1)"),
        event("W1234abcd", "https://name:secret@example.org/c"),
      ])}
    />,
  );
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /网页来源 · 2/ }));
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["https://example.org/a", "https://example.org/b"]);
});
