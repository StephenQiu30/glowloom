import { jest } from '@jest/globals';
import { setTimeout as delay } from 'node:timers/promises';

// Test doubles whose return type is intentionally configured later.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TestDouble = (...args: any[]) => any;

export function mockFn(implementation?: TestDouble) {
  return jest.fn(implementation);
}

const globals = new Map<PropertyKey, PropertyDescriptor | undefined>();

export function stubGlobal(name: PropertyKey, value: unknown) {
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
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  globals.clear();
}

export async function retryAssertion<T>(
  check: () => T | Promise<T>,
  options: { timeout?: number; interval?: number } | number = {},
): Promise<T> {
  const { timeout = 1000, interval = 50 } =
    typeof options === 'number' ? { timeout: options } : options;
  const started = performance.now();
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (performance.now() - started >= timeout) throw error;
      if ('clock' in setTimeout) jest.advanceTimersByTime(interval);
      else await delay(interval);
    }
  }
}
