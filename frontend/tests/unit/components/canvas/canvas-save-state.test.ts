import { expect, it } from "@jest/globals";
import { canvasSaveState } from "@/components/canvas/lib/canvas-save-state";

const confirmed = {
  connected: true,
  dirty: false,
  unsafeToLeave: false,
  migration: false,
  recovery: [],
  recoveryRemaining: 0,
  phase: "已保存",
  dto: { revision: "8" },
};
it("requires matching server revision and an empty recovery queue before announcing saved", () => {
  expect(canvasSaveState(confirmed, "8")).toEqual({
    state: "synced",
    label: "已保存",
  });
  for (const [view, revision] of [
    [confirmed, ""],
    [confirmed, "9"],
    [{ ...confirmed, migration: true }, "8"],
    [{ ...confirmed, recoveryRemaining: 1 }, "8"],
    [{ ...confirmed, recovery: [{}] }, "8"],
    [{ ...confirmed, unsafeToLeave: true }, "8"],
    [{ ...confirmed, dirty: true }, "8"],
  ] as const) {
    const status = canvasSaveState(view, revision);
    expect(status.state).toBe("pending");
    expect(status.label).not.toBe("已保存");
  }
});
it("preserves an unknown acknowledgement or offline state instead of claiming a new save", () => {
  const uncertain = { ...confirmed, dirty: true, phase: "保存结果未确认" };
  expect(canvasSaveState(uncertain, "8").label).toBe("保存结果未确认");
  expect(canvasSaveState({ ...uncertain, connected: false }, "8")).toEqual({
    state: "offline",
    label: "保存结果未确认",
  });
  expect(canvasSaveState({ ...confirmed, connected: false }, "8").label).toBe(
    "连接已断开",
  );
});
