import { jest } from "@jest/globals";
import { setTimeout as delay } from "node:timers/promises";

// Test doubles whose return type is intentionally configured later.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TestDouble = (...args: any[]) => any;

const initialImplementations = new Map<jest.Mock<TestDouble>, TestDouble>();

export function mockFn(implementation?: TestDouble) {
  const mock = jest.fn(implementation);
  if (implementation) initialImplementations.set(mock, implementation);
  return mock;
}

// Clearing fixture state also restores the defaults assigned at declaration.
export function resetTestMocks() {
  jest.resetAllMocks();
  for (const [mock, implementation] of initialImplementations) {
    mock.mockImplementation(implementation);
  }
}

export function mockedFunction<T extends TestDouble>(fn: T) {
  return jest.mocked(fn) as unknown as jest.Mock<
    (...args: Parameters<T>) => ReturnType<T>
  >;
}

const globals = new Map<PropertyKey, PropertyDescriptor | undefined>();
const browser = globalThis as typeof globalThis & {
  setTestUrl?: (url: string) => void;
};
let originalUrl: string | undefined;
const environment = new Map<string, string | undefined>();

export function stubGlobal(name: PropertyKey, value: unknown) {
  if (name === "location" && value instanceof URL && browser.setTestUrl) {
    originalUrl ??= location.href;
    browser.setTestUrl(value.href);
    return;
  }
  if (!globals.has(name)) {
    globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
}

export function restoreGlobals() {
  if (originalUrl && browser.setTestUrl) {
    browser.setTestUrl(originalUrl);
    originalUrl = undefined;
  }
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  globals.clear();
}

export function stubEnv(name: string, value: string | undefined) {
  if (!environment.has(name)) environment.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

export function restoreEnv() {
  for (const [name, value] of environment) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  environment.clear();
}

export async function retryAssertion<T>(
  check: () => T | Promise<T>,
  options: { timeout?: number; interval?: number } | number = {},
): Promise<T> {
  const { timeout = 1000, interval = 50 } =
    typeof options === "number" ? { timeout: options } : options;
  const started = performance.now();
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (performance.now() - started >= timeout) throw error;
      if ("clock" in setTimeout) jest.advanceTimersByTime(interval);
      else await delay(interval);
    }
  }
}

// Select the clocks a fixture controls while leaving unrelated browser APIs live.
const timerApis = [
  "Date",
  "hrtime",
  "nextTick",
  "performance",
  "queueMicrotask",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "setImmediate",
  "clearImmediate",
  "setInterval",
  "clearInterval",
  "setTimeout",
  "clearTimeout",
] as const;

export function useFakeClock(apis: (typeof timerApis)[number][]) {
  jest.useFakeTimers({
    doNotFake: timerApis.filter((api) => !apis.includes(api)),
  });
}
