import { describe, expect, it } from "@jest/globals";
import {
  mergeRun,
  readMemoryUpdate,
  readMemoryUpdates,
  type ConversationRun,
} from "@/components/conversations/conversation-state";

describe("conversation memory updates state", () => {
  it("parses valid memory.preference.updated payloads and ignores malformed items", () => {
    const valid = readMemoryUpdate({
      action: "saved",
      preference: {
        id: "11111111-1111-4111-8111-111111111111",
        scope: "project",
        pref_key: "分镜比例",
        pref_value: "默认 9:16 竖屏",
      },
    });
    expect(valid).toEqual({
      action: "saved",
      preference: {
        id: "11111111-1111-4111-8111-111111111111",
        scope: "project",
        pref_key: "分镜比例",
        pref_value: "默认 9:16 竖屏",
      },
    });
    expect(readMemoryUpdate({ action: "unknown" })).toBeUndefined();
    expect(
      readMemoryUpdates([
        valid,
        { action: "saved", preference: { id: "", scope: "actor" } },
      ]),
    ).toHaveLength(1);
  });

  it("preserves live memoryUpdates across mergeRun snapshots", () => {
    const snapshot = {
      root_run_id: "run-1",
      session_id: "sess-1",
      submission_id: "sub-1",
      goal: "记住我喜欢竖屏节奏",
      manifest: {},
      execution_available: true,
      state: { status: "running", execution_revision: 1 },
      snapshot_cursor: "1:0",
      messages_page: { items: [], through: "1:0" },
      events: [],
    } as unknown as API.RunSnapshot;

    const current: ConversationRun = {
      snapshot,
      messages: [],
      memoryUpdates: [
        {
          action: "saved",
          preference: {
            id: "pref-1",
            scope: "project",
            pref_key: "分镜节奏",
            pref_value: "9:16 竖屏强钩子",
          },
        },
      ],
    };

    const merged = mergeRun(current, {
      ...snapshot,
      state: { status: "completed", execution_revision: 2 },
    } as unknown as API.RunSnapshot);

    expect(merged.memoryUpdates).toEqual(current.memoryUpdates);
  });
});
