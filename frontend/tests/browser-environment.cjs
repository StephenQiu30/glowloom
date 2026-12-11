const {
  default: BaseEnvironment,
} = require("@jest/environment-jsdom-abstract");
const jsdom = require("jsdom");

// Tests use the same Node Web APIs as the route handlers and the browser DOM
// provided by jsdom for React.
class BrowserEnvironment extends BaseEnvironment {
  constructor(config, context) {
    super(config, context, jsdom);
  }

  async setup() {
    await super.setup();
    this.global.setTestUrl = (url) => this.dom.reconfigure({ url });
    const nodeRequestInit = (init) => {
      const signal = init?.signal;
      if (!signal || signal instanceof globalThis.AbortSignal) {
        return init;
      }
      // The browser AbortSignal is also used by DOM event listeners. Bridge it
      // only when a request crosses into Node's fetch implementation.
      const controller = new globalThis.AbortController();
      const abort = () => controller.abort(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      return { ...init, signal: controller.signal };
    };
    this.global.Request = class BrowserRequest extends globalThis.Request {
      constructor(input, init) {
        super(input, nodeRequestInit(init));
      }
    };
    this.global.fetch = (input, init) =>
      globalThis.fetch(input, nodeRequestInit(init));
    // jsdom does not load blob URLs. Keep native object URLs for Node blobs,
    // while DOM File previews use an opaque URL from their own browser realm.
    let nextPreview = 0;
    this.global.URL.createObjectURL ??= (blob) =>
      blob instanceof this.global.Blob
        ? `blob:${this.global.location.origin}/jest-preview-${++nextPreview}`
        : globalThis.URL.createObjectURL(blob);
    this.global.URL.revokeObjectURL ??= globalThis.URL.revokeObjectURL;
    for (const name of [
      "Response",
      "Headers",
      "TextEncoder",
      "TextDecoder",
      "ReadableStream",
      "WritableStream",
      "TransformStream",
      "setImmediate",
      "clearImmediate",
    ]) {
      this.global[name] ??= globalThis[name];
    }
  }
}

module.exports = BrowserEnvironment;
