// Adapted from basketikun/infinite-canvas @ 9f2bd9f, web/src/lib/canvas/canvas-event-bus.ts.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
export type Handler = (payload: unknown) => void;
export function createCanvasEvents() {
  const handlers = new Map<string, Set<Handler>>();
  function emit(event: string, payload?: unknown) {
    handlers.get(event)?.forEach(handler => {
      try {
        handler(payload);
      } catch (error) {
        console.error('[canvas-event] ' + event, error);
      }
    });
  }
  function on(event: string, handler: Handler) {
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (!set.size && handlers.get(event) === set) handlers.delete(event);
    };
  }
  return {on, emit};
}
