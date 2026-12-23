import type { CanvasActivity } from "@glowloom/canvas";
import { expect, it, jest } from "@jest/globals";
import {
  activityTargets,
  activeConflict,
  outsideIndicator,
  presenceColors,
} from "@/components/canvas-editor/lib/canvas-activities";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import type { YjsPeer } from "@/components/canvas/canvas-live-packet";

const node: CanvasNodeData = {
  id: "moving",
  title: "远景",
  type: "text",
  position: { x: 10, y: 90 },
  width: 200,
  height: 120,
};
const nodes = new Map([[node.id, node]]);
const activity = {
  kind: "move",
  nodeIds: [node.id],
  positions: [{ x: 552.5, y: 60 }],
} as const;
function peer(input: Partial<CanvasActivity> = {}): YjsPeer {
  return {
    actorId: "a",
    clientId: "a1",
    updatedAt: "",
    writable: true,
    cursor: null,
    activity: {
      ...activity,
      nodeIds: [node.id],
      positions: [...activity.positions],
      ...input,
    },
  };
}
const edited = new Set(["other", node.id]);

it("uses the order of the presence packet, including holes from concurrently removed targets", () => {
  const get = jest.fn((id: string) => nodes.get(id));
  const moving = peer({
    nodeIds: ["deleted", node.id],
    positions: [{ x: 777, y: 222 }, ...activity.positions],
  });
  const targets = activityTargets(moving, { get });
  expect(targets).toHaveLength(1);
  expect(targets[0].position).toEqual(activity.positions[0]);
  expect(node.position).toEqual({ x: 10, y: 90 });
  expect(get).toHaveBeenCalledTimes(2);
  expect(activityTargets({ ...moving, writable: false }, { get })[0]).toBe(
    node,
  );
});
it("protects a whole selection during an active drag or resize without blocking unrelated edits", () => {
  const drag = peer();
  expect(activeConflict([drag], nodes, edited, "geometry")).toBe(drag);
  expect(
    activeConflict(
      [peer({ kind: "resize", positions: undefined })],
      nodes,
      edited,
      "geometry",
    ),
  ).toBeTruthy();
  expect(
    activeConflict([drag], nodes, new Set(["other"]), "geometry"),
  ).toBeUndefined();
  const writing = peer({ kind: "edit", positions: undefined });
  expect(activeConflict([writing], nodes, edited, "geometry")).toBeUndefined();
  expect(activeConflict([writing], nodes, edited, "delete")).toBe(writing);
  expect(activeConflict([drag], nodes, edited, "delete")).toBe(drag);
});
it("never locks from a pointer down, an acknowledged drop, a viewer, selection or missing targets", () => {
  for (const p of [
    peer({ positions: undefined }),
    peer({ positions: [node.position] }),
    { ...peer(), writable: false },
    peer({ kind: "select" }),
    peer({ nodeIds: ["missing"] }),
  ]) {
    for (const action of ["geometry", "delete"] as const)
      expect(activeConflict([p], nodes, edited, action)).toBeUndefined();
  }
  expect(
    activeConflict([peer()], new Map(), edited, "geometry"),
  ).toBeUndefined();
});
it("keeps identities consistent across pages regardless of join order", () => {
  const one = presenceColors(["a", "1a", "2a"]);
  const two = presenceColors(["2a", "1a", "a"]);
  const ids = ["a", "1a", "2a"];
  expect(ids.map(one)).toEqual(ids.map(two));
  expect(new Set(ids.map(one)).size).toBe(3);
  expect(one("observer")).toBe("var(--muted-foreground)");
});
it("keeps indicators outside of controls and aimed at the right region at different zoom levels", () => {
  const far = { ...node, position: { x: 1900, y: -2300 } };
  const point = outsideIndicator(
    far,
    { left: 10, top: 0, right: 810, bottom: 600 },
    0.5,
    { top: 40, bottom: 40 },
  );
  expect(point!.x).toBeGreaterThan(200);
  expect(point!.x).toBeLessThan(400);
  expect(point!.y).toBeGreaterThanOrEqual(40);
  expect(point!.y).toBeLessThan(150);
  expect(
    outsideIndicator(far, { left: 10, top: 0, right: 80, bottom: 60 }, 1, {
      top: 40,
      bottom: 40,
    }),
  ).toBeUndefined();
});
