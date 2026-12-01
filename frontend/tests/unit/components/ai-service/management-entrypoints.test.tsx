import { cleanup, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

jest.doMock("@/components/layout/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => children,
}));

jest.doMock("@/components/ai-service/ai-service-admin", () => ({
  AiServiceAdmin: ({
    entry = "models",
    initialProvider,
  }: {
    entry?: string;
    initialProvider?: string;
  }) => <div>{initialProvider ? `${entry}:${initialProvider}` : entry}</div>,
}));

const { default: Models } =
  require("@/app/admin/models/page") as typeof import("@/app/admin/models/page");
const { default: Suppliers } =
  require("@/app/admin/models/suppliers/page") as typeof import("@/app/admin/models/suppliers/page");
const { default: Providers } =
  require("@/app/admin/providers/page") as typeof import("@/app/admin/providers/page");
const { default: PlatformBilling } =
  require("@/app/admin/billing/page") as typeof import("@/app/admin/billing/page");

afterEach(cleanup);

it("opens each management entry at its own canonical route", async () => {
  render(<Models />);
  render(
    await Providers({ searchParams: Promise.resolve({ provider: "openai" }) }),
  );
  render(<Suppliers />);
  render(<PlatformBilling />);
  expect(screen.getByText("models")).toBeTruthy();
  expect(screen.getByText("providers:openai")).toBeTruthy();
  expect(screen.getByText("suppliers")).toBeTruthy();
  expect(screen.getByText("billing")).toBeTruthy();
});
