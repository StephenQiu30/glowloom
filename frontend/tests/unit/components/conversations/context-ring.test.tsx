import { afterEach, expect, it } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ContextRing } from "@/components/conversations/context-ring";
import {
  contextPercent,
  readContextUsage,
} from "@/components/conversations/context-usage";

afterEach(cleanup);
const usage = (payload: Record<string, unknown>): API.CommittedEvent => ({
  event_type: "context.usage",
  payload,
});
const estimate = usage({
  context_id: "a",
  phase: "assembled",
  source: "estimate",
  estimated_input_tokens: 4211,
  available_input_tokens: 1038336,
});
const measured = usage({
  context_id: "a",
  phase: "answer",
  source: "provider_usage",
  input_tokens: 3939,
  output_tokens: 1010,
  cache_read_tokens: 800,
  history_turns: 1,
  episode_verified: true,
  summary_count: 2,
  available_input_tokens: 1038336,
});
const run = (
  events: API.CommittedEvent[],
  status = "completed",
  id = "a",
  revision = 1,
) => ({
  root_run_id: id,
  session_id: "session",
  events,
  manifest: { model_key: "test/reader" },
  state: { status, execution_revision: revision },
});
it.each([
  [0, 100, "0%"],
  [1, 1038336, "不足 1%"],
  [4211, 1038336, "不足 1%"],
  [3939, 1038336, "不足 1%"],
  [160000, 258000, "62%"],
  [99999, 100000, "超过 99%"],
  [100001, 100000, "超过 100%"],
  [100, 100, "100%"],
  [120, 100, "120%"],
] as const)("shows honest precision for %d of %d", (n, d, expected) => {
  expect(contextPercent(n, d)).toBe(expected);
});
it("keeps the final receipt for one assembly and never carries it into the next", () => {
  expect(
    readContextUsage([
      estimate,
      measured,
      estimate,
      usage({ input_tokens: -1 }),
    ])?.used,
  ).toBe(3939);
  expect(
    readContextUsage([
      estimate,
      measured,
      usage({ ...estimate.payload, context_id: "b" }),
      measured,
    ]),
  ).toMatchObject({ used: 4211, estimated: true });
  expect(
    readContextUsage([
      usage({ input_tokens: null, estimated_input_tokens: 4 }),
    ]),
  ).toMatchObject({ estimated: true, used: 4 });
  expect(
    readContextUsage([usage({ input_tokens: 0, source: "missing" })]),
  ).toBeUndefined();
  expect(
    readContextUsage([usage({ input_tokens: 12, cache_read_tokens: 13 })])
      ?.cache,
  ).toBeUndefined();
  expect(
    readContextUsage([usage({ input_tokens: Number.MAX_SAFE_INTEGER + 1 })]),
  ).toBeUndefined();
  expect(
    readContextUsage([
      estimate,
      usage({ ...estimate.payload, phase: "answer", history_turns: 3 }),
      estimate,
    ])?.history,
  ).toBe(3);
});
it("keeps the trigger icon-only and shows a compact window summary", () => {
  const view = render(<ContextRing run={run([measured])} />);
  const trigger = screen.getByRole("button", { name: /上次回答输入/ });
  expect(trigger.textContent).toBe("");
  fireEvent.click(trigger);
  expect(screen.getByText("上下文窗口")).toBeTruthy();
  expect(screen.getByText("已用 不足 1%")).toBeTruthy();
  expect(screen.getByText("3.9k / 1M Token")).toBeTruthy();
  expect(screen.getByRole("dialog").textContent).not.toMatch(
    /模型|缓存|历史|输出|3,939/,
  );
  view.rerender(
    <ContextRing
      run={run([
        usage({ input_tokens: 160000, available_input_tokens: 258000 }),
      ])}
    />,
  );
  expect(screen.getByText("已用 62%")).toBeTruthy();
  expect(screen.getByText("160k / 258k Token")).toBeTruthy();
  view.rerender(
    <ContextRing
      run={{
        ...run([]),
        messages_page: { items: [{ kind: "assistant" }] } as API.MessagePage,
      }}
    />,
  );
  expect(screen.getByRole("button", { name: "上次回答用量未知" })).toBeTruthy();
  expect(screen.queryByRole("meter")).toBeNull();
});
it("distinguishes the assembly, the previous answer and the budget without adding cached or output tokens", () => {
  const view = render(<ContextRing run={run([estimate], "running")} />);
  fireEvent.click(screen.getByRole("button", { name: /预计输入.*不足 1%/ }));
  expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("4211");
  view.rerender(<ContextRing run={run([estimate, measured])} />);
  expect(
    screen.getByRole("button", { name: /上次回答输入.*不足 1%/ }),
  ).toBeTruthy();
  const meter = screen.getByRole("meter");
  expect(meter.getAttribute("aria-valuenow")).toBe("3939");
  expect(meter.getAttribute("aria-valuemax")).toBe("1038336");
  expect(meter.getAttribute("aria-valuetext")).toBe("不足 1%");
  expect(screen.getByText("3.9k / 1M Token")).toBeTruthy();
});
it("reports missing budgets, thresholds and overflow honestly", () => {
  const view = render(
    <ContextRing
      run={run([
        usage({ estimated_input_tokens: 42, available_input_tokens: 0 }),
      ])}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /上次回答预计输入.*42 Token/ }),
  );
  expect(screen.queryByRole("meter")).toBeNull();
  expect(screen.getByText(/预算未知/)).toBeTruthy();
  expect(screen.getByText("42 Token")).toBeTruthy();
  const withCount = (n: number) =>
    run([
      usage({
        input_tokens: n,
        available_input_tokens: 100000,
        history_turns: 0,
      }),
    ]);
  view.rerender(<ContextRing run={withCount(77999)} />);
  expect(screen.queryByText(/建议整理/)).toBeNull();
  view.rerender(<ContextRing run={withCount(78000)} />);
  expect(screen.getByText(/建议整理/)).toBeTruthy();
  view.rerender(<ContextRing run={withCount(100100)} />);
  expect(screen.getByText(/已超出输入预算/)).toBeTruthy();
  expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe(
    "100000",
  );
});
it("separates unsuccessful turns and never substitutes another session's receipt", () => {
  const current = run([estimate], "failed", "retry", 2);
  const view = render(<ContextRing run={current} previous={run([measured])} />);
  fireEvent.click(screen.getByRole("button", { name: "本次用量未知" }));
  expect(screen.getByText(/上次成功回答/)).toBeTruthy();
  expect(view.container.textContent).not.toContain("不足 1%");
  view.rerender(
    <ContextRing
      run={current}
      previous={{ ...run([measured]), session_id: "other" }}
    />,
  );
  expect(screen.queryByText(/上次成功回答/)).toBeNull();
});
