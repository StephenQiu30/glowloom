import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { RecoveryField } from "@glowloom/canvas/recovery";
import { CanvasLocalDrafts } from "@/components/canvas-editor/controls/canvas-local-drafts.tsx";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

it("shows both landing positions on demand and keeps the current position without replay", async () => {
  const cell = (x: number) => ({
    exists: true,
    value: { position: { x, y: 25 } },
  });
  const field: RecoveryField = {
    key: "placement",
    id: "node",
    targetId: "node",
    field: "placement",
    collection: "nodes",
    generation: 1,
    copyRequired: false,
    before: cell(0),
    current: cell(20),
    after: cell(44),
  };
  const apply = mockFn(),
    discard = mockFn().mockResolvedValue(undefined);
  render(
    <CanvasLocalDrafts
      sources={[
        { sourceId: "moved", reason: "FIELD_CONFLICT", fields: [field] },
      ]}
      nodeName={() => "开场镜头"}
      commitSeq="84"
      writable
      apply={apply}
      discard={discard}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /修改冲突/ }));
  expect(await screen.findByText("开场镜头")).toBeTruthy();
  expect(screen.getByText(/X 20，Y 25/)).toBeTruthy();
  expect(screen.getByText(/X 44，Y 25/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保留当前版本" }));
  fireEvent.click(screen.getByRole("button", { name: "确认放弃这份草稿" }));
  await waitFor(() => expect(discard).toHaveBeenCalledWith("moved"));
  expect(apply).not.toHaveBeenCalled();
});

it("keeps a deleted node's palette private on refresh and creates a copy only on request", async () => {
  const field: RecoveryField = {
    key: "palette",
    id: "node",
    targetId: "node",
    field: "native",
    collection: "nodes",
    generation: 1,
    copyRequired: true,
    before: { exists: true },
    current: { exists: false },
    after: {
      exists: true,
      value: {
        config: {
          cinema_kit: { palette: { name: "沙漠史诗色调" } },
          draft: { composer: { modelVersion: "internal-id" } },
        },
      },
    },
  };
  const apply = mockFn().mockResolvedValue(undefined),
    discard = mockFn().mockResolvedValue(undefined);
  render(
    <CanvasLocalDrafts
      sources={[{ sourceId: "source", fields: [field] }]}
      commitSeq="63"
      writable
      apply={apply}
      discard={discard}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "本页草稿" }));
  expect(await screen.findByText(/沙漠史诗色调/)).toBeTruthy();
  expect(document.body.textContent).not.toContain("internal-id");
  fireEvent.click(screen.getByRole("button", { name: "放弃草稿" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(discard).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "另存为新节点" }));
  await waitFor(() =>
    expect(apply).toHaveBeenCalledWith(
      "source",
      [{ ...field, copyNode: true }],
      "63",
    ),
  );
});
