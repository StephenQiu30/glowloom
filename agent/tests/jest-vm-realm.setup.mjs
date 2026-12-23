// Jest's `jest-environment-node` exposes host-realm `globalThis.structuredClone`,
// which returns plain objects/arrays carrying host prototypes inside Jest's VM
// realm and trips `@earendil-works/chord`'s same-realm `copyJson` prototype check
// (used by `@earendil-works/pi-durable` and `@earendil-works/pi-ai`).
const hostStructuredClone = globalThis.structuredClone;

function isPlainJsonContainer(value) {
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

globalThis.structuredClone = (value, options) => {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (!isPlainJsonContainer(value)) {
    return hostStructuredClone(value, options);
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return hostStructuredClone(value, options);
  }
};
