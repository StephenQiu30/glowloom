import { DirectorHistory } from "@/components/canvas-editor/director/director-history.ts";
import { migrateDirectorDocument } from "@/components/canvas-editor/director/director-workspaces.ts";
import { emptyDirectorConfig } from "@/components/canvas-editor/director/director-model.ts";

import { expect, it } from "@jest/globals";

it("undoes only the active workspace and rejects stale collaboration baselines", () => {
  const history = new DirectorHistory(),
    a = migrateDirectorDocument(emptyDirectorConfig()),
    b = structuredClone(a);
  b.workspaces.static.background = "#ffffff";
  history.record(a, b, "epoch");
  const c = structuredClone(b);
  c.mode = "dynamic";
  c.workspaces.dynamic.background = "#ff0000";
  history.record(b, c, "epoch");
  const undo = history.prepare(c, "epoch", "undo");
  expect(undo.next.workspaces.static.background).toBe("#ffffff");
  expect(undo.next.workspaces.dynamic.background).toBe(
    a.workspaces.dynamic.background,
  );
  undo.accept();
  expect(history.available("static", "undo")).toBe(true);
  expect(history.available("dynamic", "redo")).toBe(true);
  const changed = structuredClone(b);
  changed.workspaces.static.background = "#00ff00";
  expect(() => history.prepare(changed, "epoch", "undo")).toThrow();
  expect(() => history.prepare(b, "new-epoch", "undo")).toThrow();
});
