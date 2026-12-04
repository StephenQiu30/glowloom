/** Isolated source-page acceptance. All identities and facts below are synthetic. */
import {
  fixtureDaily,
  fixtureTotals,
  fixtureStatuses,
  fixtureLogSource,
  fixtureUUID as uuid,
} from "./insights-data";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { SessionProvider } from "@/components/auth/session";
import { SpaceProvider } from "@/components/spaces/space-context";
import { BasicLayout } from "@/components/layout/basic-layout";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/feedback/toaster";
import { installDevelopmentTransport } from "@/lib/development-transport";
import { RequestError } from "@/lib/request";
import { LogCenter } from "@/app/admin/logs/log-center";
import { Diagnostics } from "@/app/admin/health/_components/diagnostics";
import { AuditEvents } from "@/app/admin/audit/_components/audit-events";
import { DataCenter } from "@/app/admin/analytics/data-center";
import { Analytics } from "@/components/insights/analytics";
import "@/app/globals.css";
const params = new URLSearchParams(location.search),
  page = params.get("page") ?? "diagnostics",
  role = params.get("role") ?? "admin",
  state = params.get("state") ?? "populated";
const now = new Date().toISOString(),
  from = new Date(Date.now() - 7 * 86400000).toISOString();
const session = {
  actor: {
    id: uuid(1),
    email: "insights@example.test",
    display_name: "合成验收账号",
    platform_role: role === "admin" ? "platform_admin" : "creator",
    status: "active",
    revision: "1",
    capabilities: [],
  },
  session_id: uuid(2),
  csrf_token: "fixture-only",
  credential_epoch: "1",
  persistent: false,
  server_time: now,
  session_protocol: "v1",
  upgrade_available: false,
  last_active_at: now,
  idle_expires_at: new Date(Date.now() + 3600000).toISOString(),
  absolute_expires_at: new Date(Date.now() + 3600000).toISOString(),
};
const source = fixtureLogSource(now, state);
let calls = 0;
installDevelopmentTransport({
  matches: (path) => path === "/tests/browser/insights.html",
  request: async (url, options) => {
    if (url === "/api/session") return session;
    if (url === "/api/me/preferences")
      return {
        revision: "1",
        theme: params.get("theme") ?? "dark",
        canvas_background: "dots",
        prompt_suffix: "",
      };
    if (url === "/api/me/spaces")
      return {
        items: [
          {
            id: uuid(5),
            name: "合成个人空间",
            kind: "personal",
            role: "owner",
            writable: true,
          },
        ],
      };
    if (url === "/api/projects") return { items: [], next_cursor: null };
    if (
      url.includes("diagnostics") ||
      url.includes("audit-events") ||
      url.includes("log-center") ||
      url.includes("analytics")
    ) {
      calls++;
      if (state === "loading")
        await new Promise((resolve) => setTimeout(resolve, 3600000));
      await new Promise((resolve) => setTimeout(resolve, 180));
      if (state === "error")
        throw new RequestError("dependency_unavailable", 503, {
          fixture: true,
        });
      if (role !== "admin" && !url.endsWith("/creation"))
        throw new RequestError("forbidden", 403, { fixture: true });
    }
    if (url === "/api/platform/log-center") {
      const end = new Date(now);
      const start = new Date(+end - 24 * 3600000);
      const empty = state === "empty";
      const services = ["web", "backend", "worker"];
      const buckets = empty
        ? []
        : [
            {
              start: start.toISOString(),
              service: "backend",
              outcome: "ok",
              events: 40,
            },
            {
              start: new Date(+start + 4 * 3600000).toISOString(),
              service: "web",
              outcome: "warn",
              events: 2,
            },
            {
              start: new Date(+start + 8 * 3600000).toISOString(),
              service: "worker",
              outcome: "timeout",
              events: 3,
            },
          ].filter(
            (b) =>
              (!options.params?.service ||
                options.params.service === b.service) &&
              (!options.params?.outcome ||
                options.params.outcome === b.outcome),
          );
      return {
        role: "platform",
        environment: "fixture",
        from: start.toISOString(),
        to: now,
        retained_from: from,
        events: buckets
          .flatMap((b) =>
            Array.from({ length: b.events }, (_, i) => ({
              seq: services.indexOf(b.service) * 100 + i,
              service: b.service,
              operation:
                b.service === "worker" ? "queue.claimed" : "http.request",
              outcome: b.outcome,
              occurred_at: new Date(
                Date.parse(b.start) + i * 1000,
              ).toISOString(),
            })),
          )
          .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)),
        issues: buckets
          .filter((b) => b.outcome === "timeout")
          .map((b) => ({
            fingerprint: "e".repeat(32),
            service: b.service,
            operation: "queue.claimed",
            outcome: b.outcome,
            tasks: 0,
            attempts: 0,
            events: b.events,
            first_at: b.start,
            last_at: new Date(
              Date.parse(b.start) + (b.events - 1) * 1000,
            ).toISOString(),
            state: "new",
            revision: 0,
          })),
        sources: services.map((service) => ({
          service,
          status: empty ? "disabled" : "healthy",
          drops: 0,
        })),
        analysis: { interval_seconds: 3600, buckets },
      } satisfies API.CenterPage;
    }
    if (url === "/api/platform/diagnostics/overview") return source.overview;
    if (url === "/api/platform/diagnostics/logs")
      return source.logs(options.params?.cursor);
    if (url.startsWith("/api/platform/diagnostics/logs/")) {
      const detail = source.detail(
        url.slice("/api/platform/diagnostics/logs/".length),
      );
      if (!detail) throw new RequestError("not_found", 404, { fixture: true });
      return detail;
    }
    if (url === "/api/platform/audit-events")
      return source.audit(options.params?.cursor);
    if (url === "/api/analytics/creation") {
      const empty = state === "empty";
      return {
        accepted_operations: empty ? 0 : 128,
        as_of: now,
        attempts: empty ? 0 : 152,
        cancelled_operations: empty ? 0 : 4,
        completed_operations: empty ? 0 : 110,
        cost_micros: null,
        coverage: {
          capabilities: [],
          max_operations: 10000,
          source: "operation_facts",
          status: state === "partial" ? "partial" : "available",
          truncated: state === "partial",
        },
        daily: empty ? [] : fixtureDaily(Date.now()),
        entries: empty
          ? []
          : [
              { key: "canvas", operations: 100 },
              { key: "agent", operations: 28 },
            ],
        failed_operations: empty ? 0 : 8,
        from,
        models: empty
          ? []
          : [
              {
                model_id: uuid(30),
                model_name: "合成视频模型",
                operations: 128,
              },
            ],
        outputs: empty ? 0 : 140,
        partial_operations: empty ? 0 : 2,
        profit_micros: null,
        revenue_micros: null,
        scope: options.params?.scope ?? "personal",
        statuses: empty ? [] : fixtureStatuses,
        terminal_success_rate: empty ? null : fixtureTotals.rate,
        timezone: "Asia/Shanghai",
        to: now,
        unknown_operations: empty ? 0 : 4,
      };
    }
    if (url === "/api/analytics/business")
      return {
        as_of: now,
        capabilities: [],
        cost_micros: null,
        profit_micros: null,
        reason: "finance_authority_unconnected",
        refund_micros: null,
        revenue_micros: null,
        status: "unavailable",
      };
    if (url === "/api/platform/data-center") {
      return {
        version: "dc-1",
        generation: 1,
        as_of: now,
        server_time: now,
        environment: "fixture",
        prior_from: from,
        prior_to: now,
        suppressed: false,
        criteria: {
          from: from.slice(0, 10),
          to: now.slice(0, 10),
          zone: "Asia/Shanghai",
          compare: "previous",
          dimension: "model",
          unit: "actor",
          window: 7,
          interval: "day",
          metric: "failure",
          period: "current",
        },
        authority: { details: true, finance: true, exportable: true },
        metrics: {
          tasks: {
            current: 150,
            previous: 120,
            current_base: 150,
            previous_base: 120,
          },
          failure: {
            current: 6,
            previous: 9,
            current_base: 140,
            previous_base: 110,
          },
          creators: {
            current: 24,
            previous: 18,
            current_base: 24,
            previous_base: 18,
          },
          outputs: {
            current: 140,
            previous: 105,
            current_base: 150,
            previous_base: 120,
          },
        },
        groups: [
          {
            key: uuid(30),
            label: "Seedance 2.0 Mini",
            current: 4,
            previous: 7,
            current_base: 90,
            previous_base: 75,
          },
          {
            key: uuid(31),
            label: "DeepSeek Flash",
            current: 2,
            previous: 2,
            current_base: 50,
            previous_base: 35,
          },
        ],
        trend: fixtureDaily(Date.now()).map((d) => ({
          day: d.date,
          current: d.accepted,
          previous: Math.max(1, d.accepted - 2),
          current_base: d.accepted + 1,
          previous_base: d.accepted,
        })),
        outcomes: {
          success: {
            current: 134,
            previous: 101,
            current_base: 140,
            previous_base: 110,
          },
          failed: {
            current: 6,
            previous: 9,
            current_base: 140,
            previous_base: 110,
          },
          pending: {
            current: 10,
            previous: 10,
            current_base: 150,
            previous_base: 120,
          },
        },
        models: [
          {
            key: uuid(30),
            label: "Seedance 2.0 Mini",
            tasks: 90,
            attempts: 96,
            retried: 6,
            timed: 88,
            p95: 3420,
            previous_p95: 3890,
          },
          {
            key: uuid(31),
            label: "DeepSeek Flash",
            tasks: 60,
            attempts: 61,
            retried: 1,
            timed: 60,
            p95: 840,
            previous_p95: 910,
          },
        ],
        adoption: { eligible: 134, adopted: 98, observing: 12 },
        prior_adoption: { eligible: 101, adopted: 70, observing: 8 },
        funnel: [
          {
            name: "受理创作",
            entered: 24,
            completed: 24,
            lost: 0,
            pending: 0,
            manual: 0,
          },
          {
            name: "获得可用产物",
            entered: 24,
            completed: 20,
            lost: 2,
            pending: 2,
            manual: 0,
          },
          {
            name: "采用与发布",
            entered: 20,
            completed: 15,
            lost: 3,
            pending: 2,
            manual: 0,
          },
        ],
        cohorts: [
          { week: "2026-11-23", mature: 18, returned: 11, immature: 6 },
        ],
        catalog: [
          {
            kind: "tasks",
            domain: "执行网关",
            name: "受理任务",
            source: "ai.request",
            rule: "按任务标识去重统计",
            key_field: "id",
            time_field: "created_at",
            owner: "gateway",
            available: true,
            finance: false,
            count: 150,
          },
        ],
        rows: [],
      };
    }
    if (url === "/api/ai/admin/credits/heatmap") {
      const todayStr = now.slice(0, 10);
      const yearNum = Number(todayStr.slice(0, 4));
      const days = Array.from({ length: 45 }, (_, idx) => {
        const dt = new Date(Date.now() - (44 - idx) * 86400000)
          .toISOString()
          .slice(0, 10);
        const spent = ((idx * 37 + 15) % 240) + 10;
        return {
          day: dt,
          spent: String(spent),
          frozen: String(Math.round(spent * 0.15)),
          released: "8",
          granted: idx % 7 === 0 ? "300" : "0",
          purchased: idx % 10 === 0 ? "500" : "0",
          events: (idx % 9) + 1,
        };
      });
      const hourly_matrix = Array.from({ length: 7 }, (_, wd) =>
        Array.from({ length: 24 }, (_, hr) => ({
          weekday: wd,
          hour: hr,
          spent: String((wd + 1) * (hr >= 9 && hr <= 22 ? 45 : 8)),
          events: ((wd + hr) % 6) + 1,
        })),
      ).flat();
      return {
        finance: true,
        as_of: now,
        today: todayStr,
        year: yearNum,
        first_year: yearNum - 1,
        total_spent: "5840",
        total_granted: "2100",
        total_purchased: "2500",
        peak_day: todayStr,
        peak_day_spent: "249",
        active_days: 45,
        total_events: 210,
        days,
        hourly_matrix,
      };
    }
    if (url === "/api/ai/admin/credits/flow") {
      const flowDays = Number(options.params?.days ?? 30);
      return {
        finance: true,
        as_of: now,
        available: "18420",
        held: "320",
        purchased: "2500",
        purchase_entries: 5,
        days: Array.from({ length: flowDays }, (_, i) => ({
          day: new Date(Date.now() - (flowDays - 1 - i) * 86400000)
            .toISOString()
            .slice(0, 10),
          purchased: i % 6 === 0 ? "500" : "0",
          promotional: i % 7 === 0 ? "300" : "0",
          other: "0",
          frozen: "25",
          spent: String(((i * 19) % 160) + 40),
          released: "10",
        })),
      };
    }
    if (url === "/api/ai/admin/credits/movements")
      return { items: [], next: "" };
    if (url === "/api/ai/admin/credits/orders")
      return { items: [], total: 0, states: [{ state: "issued", count: 7 }] };
    if (url === "/api/platform/log-center/analytics") {
      return {
        role: "platform",
        environment: "fixture",
        from,
        to: now,
        retained_from: from,
        interval_seconds: 3600,
        summary: {
          total_calls: 2480,
          ok_calls: 2394,
          error_calls: 58,
          timeout_calls: 28,
          warn_calls: 12,
          active_services: 5,
          avg_duration_ms: 64.5,
          p95_duration_ms: 312.8,
        },
        timeline: Array.from({ length: 12 }, (_, i) => ({
          start: new Date(Date.now() - (11 - i) * 3600000).toISOString(),
          total: 180 + i * 5,
          ok: 172 + i * 5,
          error: 5,
          timeout: 3,
          avg_duration_ms: 58 + i,
          p95_duration_ms: 280 + i * 4,
        })),
        services: [
          {
            service: "backend",
            calls: 1240,
            ok_calls: 1218,
            error_calls: 18,
            timeout_calls: 4,
            avg_duration_ms: 42,
            p95_duration_ms: 145,
          },
          {
            service: "gateway",
            calls: 620,
            ok_calls: 590,
            error_calls: 22,
            timeout_calls: 8,
            avg_duration_ms: 95,
            p95_duration_ms: 410,
          },
          {
            service: "worker",
            calls: 340,
            ok_calls: 316,
            error_calls: 12,
            timeout_calls: 12,
            avg_duration_ms: 180,
            p95_duration_ms: 680,
          },
          {
            service: "provider",
            calls: 210,
            ok_calls: 200,
            error_calls: 6,
            timeout_calls: 4,
            avg_duration_ms: 420,
            p95_duration_ms: 1250,
          },
          {
            service: "web",
            calls: 70,
            ok_calls: 70,
            error_calls: 0,
            timeout_calls: 0,
            avg_duration_ms: 18,
            p95_duration_ms: 48,
          },
        ],
        endpoints: [
          {
            service: "backend",
            operation: "http.request",
            location: "GET /api/projects",
            calls: 520,
            ok_calls: 518,
            error_calls: 2,
            timeout_calls: 0,
            avg_duration_ms: 24,
            p95_duration_ms: 68,
            last_seen_at: now,
          },
          {
            service: "gateway",
            operation: "generation.accepted",
            location: "POST /api/ai/generations",
            calls: 310,
            ok_calls: 292,
            error_calls: 12,
            timeout_calls: 6,
            avg_duration_ms: 118,
            p95_duration_ms: 420,
            last_seen_at: now,
          },
          {
            service: "provider",
            operation: "provider.video_receipt",
            location: "doubao-seedance-2.0",
            calls: 210,
            ok_calls: 200,
            error_calls: 6,
            timeout_calls: 4,
            avg_duration_ms: 420,
            p95_duration_ms: 1250,
            last_seen_at: now,
          },
        ],
        status_codes: [
          { bucket: "2xx", outcome: "ok", calls: 1810 },
          { bucket: "internal", outcome: "ok", calls: 584 },
          { bucket: "4xx", outcome: "error", calls: 34 },
          { bucket: "5xx", outcome: "error", calls: 24 },
          { bucket: "internal", outcome: "timeout", calls: 28 },
        ],
      };
    }
    throw new Error(`Unhandled fixture API: ${url}`);
  },
});
// For the business screenshot exercise the actual public tab after the page is mounted.
if (page === "business")
  new MutationObserver((_, observer) => {
    const tab = Array.from(
      document.querySelectorAll<HTMLElement>("[role=tab]"),
    ).find((t) => t.textContent === "经营");
    if (tab) {
      tab.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
      observer.disconnect();
    }
  }).observe(document.body, { subtree: true, childList: true });
const screen =
  page === "logs"
    ? "platform/logs"
    : page === "audit"
      ? "audit"
      : page === "data-center" ||
          page === "data-center-topics" ||
          page === "data-center-catalog"
        ? "platform/analytics"
        : page === "creation" || page === "business"
          ? role === "admin"
            ? "platform/analytics"
            : "analytics"
          : "health";
createRoot(document.getElementById("root")!).render(
  <ThemeProvider attribute="class" defaultTheme="dark">
    <TooltipProvider>
      <SessionProvider>
        <SpaceProvider>
          <BasicLayout screen={screen}>
            {page === "logs" ? (
              <LogCenter initial={{}} />
            ) : page === "audit" ? (
              <AuditEvents />
            ) : page === "data-center" ? (
              <DataCenter view="overview" />
            ) : page === "data-center-topics" ? (
              <DataCenter view="topics" />
            ) : page === "data-center-catalog" ? (
              <DataCenter view="catalog" />
            ) : screen === "analytics" || screen === "platform/analytics" ? (
              <Analytics management={screen === "platform/analytics"} />
            ) : (
              <Diagnostics />
            )}
          </BasicLayout>
        </SpaceProvider>
      </SessionProvider>
    </TooltipProvider>
    <Toaster />
  </ThemeProvider>,
);
export const fixtureCalls = () => calls;
