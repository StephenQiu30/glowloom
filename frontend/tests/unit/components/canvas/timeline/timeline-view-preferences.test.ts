import {
  setSkipJianyingReminder,
  skipJianyingReminder,
} from "@/components/canvas-editor/timeline/timeline-view-preferences.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

const key = "glowloom:timeline:jianying:skip-reminder";
afterEach(() => {
  jest.restoreAllMocks();
  localStorage.removeItem(key);
});
it("accepts only the exact optional boolean marker and removes it when reminders are restored", () => {
  expect(skipJianyingReminder()).toBe(false);
  for (const invalid of ['{"skip":true}', "1", "TRUE", "false", ""]) {
    localStorage.setItem(key, invalid);
    expect(skipJianyingReminder()).toBe(false);
  }
  const writes = jest.spyOn(Storage.prototype, "setItem");
  setSkipJianyingReminder(true);
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes).toHaveBeenCalledWith(key, "true");
  expect(skipJianyingReminder()).toBe(true);
  setSkipJianyingReminder(false);
  expect(localStorage.getItem(key)).toBeNull();
  expect(skipJianyingReminder()).toBe(false);
});
it("keeps export available when browser storage is blocked", () => {
  jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(skipJianyingReminder()).toBe(false);
  expect(() => setSkipJianyingReminder(true)).not.toThrow();
  expect(() => setSkipJianyingReminder(false)).not.toThrow();
});
