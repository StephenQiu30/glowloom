import { createDirectorDocument } from "@/components/canvas-editor/director/director-workspaces.ts";
import { parseDirectorRecoveryFile } from "@/components/canvas/director/director-recovery";

import { describe, expect, it } from "@jest/globals";

describe("director recovery files", () => {
  it("restores only a validated scene for its exact canvas and node", () => {
    const director = createDirectorDocument();
    const value = JSON.stringify({
      version: 1,
      canvas_id: "canvas",
      node_id: "node",
      director,
    });
    expect(parseDirectorRecoveryFile(value, "canvas", "node").id).toBe(
      director.id,
    );
    expect(() => parseDirectorRecoveryFile(value, "other", "node")).toThrow(
      "不属于",
    );
    expect(() => parseDirectorRecoveryFile(value, "canvas", "other")).toThrow(
      "不属于",
    );
  });
  it("rejects malformed and oversized recovery payloads", () => {
    expect(() =>
      parseDirectorRecoveryFile(
        JSON.stringify({
          version: 1,
          canvas_id: "c",
          node_id: "n",
          director: { version: 2 },
        }),
        "c",
        "n",
      ),
    ).toThrow();
    expect(() =>
      parseDirectorRecoveryFile(" ".repeat(600_001), "c", "n"),
    ).toThrow("过大");
  });
});
