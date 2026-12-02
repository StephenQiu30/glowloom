import { expect, it, afterEach } from "@jest/globals";
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  Adoption,
  Finance,
  Funnel,
  Growth,
} from "@/app/admin/analytics/report-tables";

afterEach(cleanup);

const href = (changes: Record<string, string | number | undefined>) =>
  "/admin/analytics?" +
  new URLSearchParams(
    Object.entries(changes)
      .filter((entry) => entry[1] != null)
      .map(([key, value]) => [key, String(value)]),
  ).toString();

it("按用户显示已成熟、回访和待成熟样本，链接保留同期群", () => {
  render(
    <Growth
      r={{
        cohorts: [{ week: "2026-05-04", mature: 10, returned: 2, immature: 3 }],
      }}
      href={href}
    />,
  );
  const row = screen.getByText("2026-05-04").closest("tr")!;
  expect(within(row).getByText("20.0%")).toBeTruthy();
  expect(
    within(row).getByRole("link", { name: "2" }).getAttribute("href"),
  ).toContain("metric=d7-returned");
  expect(
    within(row).getByRole("link", { name: "3" }).getAttribute("href"),
  ).toContain("group=2026-05-04");
});
it("区分观察中的产物、真实流失和可核查的手工路径", () => {
  render(
    <>
      <Funnel
        href={href}
        r={{
          criteria: { unit: "project", window: 7 },
          funnel: [
            {
              name: "获得可用产物",
              entered: 6,
              completed: 3,
              lost: 1,
              pending: 2,
              manual: 2,
            },
          ],
        }}
      />
      <Adoption
        href={href}
        r={{ adoption: { eligible: 3, adopted: 1, observing: 2 } }}
      />
    </>,
  );
  expect(screen.getByText("33.3%")).toBeTruthy();
  expect(
    screen
      .getAllByRole("link", { name: "1" })
      .map((link) => link.getAttribute("href"))
      .join(" "),
  ).toContain("metric=adoption-used");
});
it("采购按原币分列，缺少授权时不渲染财务数据", () => {
  const report = {
    authority: { finance: true },
    costs: [
      {
        currency: "USD",
        micros: "9007199254740993",
        verified: 2,
        pending: 1,
        outputs: 3,
      },
    ],
  };
  const view = render(<Finance href={href} r={report} />);
  expect(screen.getByText("9,007,199,254.740993")).toBeTruthy();
  expect(screen.getByText("待核对", { selector: "td" })).toBeTruthy();
  view.rerender(
    <Finance href={href} r={{ ...report, authority: { finance: false } }} />,
  );
  expect(screen.queryByText("USD")).toBeNull();
});
