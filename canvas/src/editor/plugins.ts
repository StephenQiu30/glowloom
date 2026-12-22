// Activation and node registration adapted from basketikun/infinite-canvas
// @ 9f2bd9f, web/src/lib/canvas/plugin-loader.ts, plugins/canvas/sdk/src/define-plugin.ts.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import type {ComponentType} from 'react';
import {
  bindCommand,
  defineCommand,
  type CanvasCommand,
} from './infinite-canvas/commands.js';
export {defineCommand, type CanvasCommand};
import type {Editor, Shape} from './editor.js';
import {createNodeRegistry} from './infinite-canvas/node-registry.js';
import {createCanvasEvents, type Handler} from './infinite-canvas/events.js';
import {PluginScope} from './infinite-canvas/scope.js';

export type ShapeProps = {
  shape: Shape;
  editor: Editor;
  isSelected: boolean;
  readOnly: boolean;
};
export type ShapeUtil = {
  type: string;
  defaultSize?: {width: number; height: number};
  canResize?: boolean;
  minSize?: {width: number; height: number};
  keepAspectRatio?: (shape: Shape) => boolean;
  getDefaultProps?: () => Shape['props'];
  component: ComponentType<ShapeProps>;
};
export type PluginContext = {
  editor: Editor;
  signal: AbortSignal;
  on: (event: string, handler: Handler) => () => void;
  listen: (listener: Parameters<Editor['listen']>[0]) => () => void;
  emit: (event: string, payload?: unknown) => void;
  onCleanup: (dispose: () => void) => void;
};
export type CanvasPlugin = {
  id: string;
  nodes?: readonly ShapeUtil[];
  commands?: readonly CanvasCommand[];
  setup?: (ctx: PluginContext) => void | (() => void);
};
export function definePlugin<T extends CanvasPlugin>(plugin: T): T {
  return plugin;
}

/** Trusted, statically imported plugins. No global runtime, remote code or credential access. */
export function createPlugins(editor: Editor) {
  const nodes = createNodeRegistry<ShapeUtil>();
  const events = createCanvasEvents();
  const commands = new Map<string, ReturnType<typeof bindCommand>>();
  const subscribers = new Set<() => void>();
  let catalog: readonly CanvasCommand[] = Object.freeze([]);
  function publish() {
    catalog = Object.freeze([...commands.values()].map(entry => entry.command));
    for (const listener of subscribers) listener();
  }
  const active = new Map<string, () => void>();
  function activate(plugin: CanvasPlugin) {
    const {id} = plugin;
    if (!id || active.has(id))
      throw new Error('Duplicate or empty plugin: ' + id);
    const ids = new Set<string>();
    for (const command of plugin.commands ?? []) {
      if (!command.id || ids.has(command.id) || commands.has(command.id))
        throw new Error('Duplicate or empty command: ' + command.id);
      ids.add(command.id);
    }
    const scope = new PluginScope();
    // React can reattach a plugin before the next microtask (StrictMode).
    // Subscriptions and DOM effects must be gone synchronously at that point.
    const cleanups: (() => void)[] = [];
    const onCleanup = (fn: () => void) => {
      scope.assertActive();
      cleanups.push(fn);
    };
    const dispose = () => {
      if (active.get(id) !== dispose) return;
      active.delete(id);
      for (const name of ids) commands.delete(name);
      if (ids.size) publish();
      nodes.unregisterPluginNodes(id);
      scope.cancel();
      for (const cleanup of cleanups.reverse()) {
        try {
          cleanup();
        } catch (error) {
          console.error('插件清理失败', id, error);
        }
      }
      cleanups.length = 0;
      void scope
        .close()
        .catch(error => console.error('插件退出失败', id, error));
    };
    active.set(id, dispose);
    try {
      for (const command of plugin.commands ?? [])
        commands.set(
          command.id,
          bindCommand(defineCommand(command), scope, editor),
        );
      nodes.registerNodeDefinitions(plugin.nodes ?? [], id);
      const cleanup = plugin.setup?.({
        editor,
        signal: scope.signal,
        onCleanup,
        on(event, listener) {
          scope.assertActive();
          const off = events.on(event, listener);
          onCleanup(off);
          return off;
        },
        listen(listener) {
          scope.assertActive();
          const off = editor.listen(listener);
          onCleanup(off);
          return off;
        },
        emit(event, payload) {
          scope.assertActive();
          events.emit(event, payload);
        },
      });
      if (cleanup) onCleanup(cleanup);
      if (ids.size) publish();
      return dispose;
    } catch (error) {
      dispose();
      throw error;
    }
  }
  return {
    nodes,
    events,
    activate,
    getCommands: () => catalog,
    subscribeCommands(listener: () => void) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    canRun(id: string, ...args: unknown[]) {
      return commands.get(id)?.canRun(...args) ?? false;
    },
    run(id: string, ...args: unknown[]) {
      const command = commands.get(id);
      if (!command) throw new Error('Unknown command: ' + id);
      return command.run(...args);
    },
    dispose() {
      for (const stop of [...active.values()].reverse()) stop();
    },
  };
}
