import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "@jest/globals";
import { WebSources } from "@/components/conversations/web-sources";

afterEach(cleanup);

it("keeps citations from multiple automatic searches without exposing a search action", () => {
  const event = (citation: string, url: string) =>
    ({
      event_type: "web.sources",
      payload: { sources: [{ citation, url }] },
    }) as API.CommittedEvent;
  const first = event("W12345678", "https://example.org/a");
  render(
    <WebSources
      events={[
        first,
        first,
        event("Wabcde123", "https://example.org/b"),
        event("Wabcdef12", "javascript:alert(1)"),
      ]}
    />,
  );
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /网页来源 · 2/ }));
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["https://example.org/a", "https://example.org/b"]);
});
