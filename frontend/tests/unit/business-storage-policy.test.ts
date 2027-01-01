import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { expect, it } from "@jest/globals";

const files = (path: string): string[] =>
  readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(path, entry.name))
      : /\.[cm]?[jt]sx?$/.test(entry.name)
        ? [join(path, entry.name)]
        : [],
  );
it("business modules avoid browser durable storage outside approved view, search history and recovery stores", () => {
  const allowed = new Set([
    "components/canvas-editor/hooks/use-canvas-view-state.ts",
    "components/canvas/yjs-workspace.tsx",
    "components/canvas-editor/director/director-view-preferences.ts",
    "components/canvas-editor/timeline/timeline-view-preferences.ts",
    // PRD14 AC-CJC-21/23 explicitly requires the canvas pending-recovery journal.
    "components/canvas-editor/lib/canvas-yjs-pending-journal.ts",
    // Design28 §7.9 requires account-isolated local search history and clearing.
    "components/layout/explore-search.tsx",
    // The invitation continuation test checks this tab-local locator never stores a proof.
    "components/auth/invitation-continuity.ts",
    // FR-USER-20 permits one session-bound team locator, revalidated on reload.
    "components/spaces/space-preference.ts",
  ]);
  const violations = files("src")
    .filter((path) => !allowed.has(relative("src", path)))
    .filter((path) => {
      const stripped = readFileSync(path, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      return /\b(localStorage|sessionStorage|indexedDB)\b|\b(caches\.(open|match|put)|serviceWorker\.register)/.test(
        stripped,
      );
    });
  expect(violations).toEqual([]);
});
