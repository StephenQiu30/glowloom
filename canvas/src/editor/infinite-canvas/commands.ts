// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/plugin-sdk/src/commands.ts and packages/workbench/src/lib/plugins/commands.ts.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import type {Editor} from '../editor.js';
import type {PluginScope} from './scope.js';

// Commands are scoped to one editor. Accept a structural schema (including
// Zod 3 and 4) so the application need not share the SDK's Zod version.
type Schema = {parse(value: unknown): unknown};
export type CanvasCommand = {
  id: string;
  title?: string;
  locations?: readonly ('canvas.toolbar' | 'canvas.contextMenu')[];
  input?: Schema;
  output?: Schema;
  enabled?: (editor: Editor, ...args: unknown[]) => boolean;
  run: (editor: Editor, ...args: unknown[]) => unknown;
};
export function defineCommand<T extends CanvasCommand>(definition: T): T {
  if (!definition.id.trim()) throw new Error('Empty command id');
  if (definition.locations?.length && !definition.title?.trim())
    throw new Error('Visible commands require a title');
  return Object.freeze({...definition});
}
export function bindCommand(
  command: CanvasCommand,
  scope: PluginScope,
  editor: Editor,
) {
  function prepare(args: unknown[]) {
    scope.assertActive();
    const values = command.input ? [command.input.parse(args[0])] : args;
    if (command.enabled && !command.enabled(editor, ...values))
      throw new Error('Command disabled: ' + command.id);
    scope.assertActive();
    return values;
  }
  function result(value: unknown) {
    scope.assertActive();
    return command.output ? command.output.parse(value) : value;
  }
  return {
    command,
    canRun(...args: unknown[]) {
      try {
        prepare(args);
        return true;
      } catch {
        return false;
      }
    },
    run(...args: unknown[]) {
      const values = prepare(args);
      return scope.track(() => {
        const value = command.run(editor, ...values);
        return value && typeof (value as Promise<unknown>).then === 'function'
          ? Promise.resolve(value).then(result)
          : result(value);
      });
    },
  };
}
