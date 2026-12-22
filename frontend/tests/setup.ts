import { mockFn } from "./test-mocks";

const { serialize, deserialize } = require("@ungap/structured-clone") as {
  serialize: (value: unknown) => unknown;
  deserialize: (value: unknown) => unknown;
};

// Keep cloned plain objects in the test realm, including values shared with Yjs.
if (typeof window !== "undefined" && !globalThis.structuredClone) {
  globalThis.structuredClone = <T>(value: T): T =>
    deserialize(serialize(value)) as T;
}

// Route tests use an inert upstream unless a test provides its own local server.
process.env.GLOWLOOM_BACKEND_ORIGIN = "http://backend.invalid";

// jsdom does not implement layout observation used by Radix form controls.
// Browser validation covers dimensions; these tests cover events and FormData.
// This baseline must survive per-test restoreGlobals(), including when
// a test temporarily substitutes its own ResizeObserver.
if (typeof window !== "undefined" && !globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// cmdk scrolls keyboard-selected options; jsdom has no scrolling layout.
if (
  typeof HTMLElement !== "undefined" &&
  !HTMLElement.prototype.scrollIntoView
) {
  HTMLElement.prototype.scrollIntoView = mockFn();
}

// Sonner follows the viewport media query; jsdom has no browser media engine.
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: mockFn(),
    removeListener: mockFn(),
    addEventListener: mockFn(),
    removeEventListener: mockFn(),
    dispatchEvent: mockFn(),
  });
}

// Pointer capture is a browser layout API used by Sonner swipe handling.
if (
  typeof HTMLElement !== "undefined" &&
  !HTMLElement.prototype.setPointerCapture
) {
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  HTMLElement.prototype.hasPointerCapture = () => false;
}
