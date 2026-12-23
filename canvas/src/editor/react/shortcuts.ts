// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/pages/canvas/project.tsx, handleKeyDown.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import type {KeyboardEvent} from 'react';
import type {Editor} from '../editor.js';
import {isCanvasShortcut} from './keyboard.js';

export function editorShortcut(
  editor: Editor,
  e: Pick<
    KeyboardEvent,
    'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'preventDefault'
  >,
) {
  if (e.altKey) return false;
  const key = e.key.toLowerCase(),
    mod = e.metaKey || e.ctrlKey;
  if (!mod && !e.shiftKey && (key === 'v' || key === 'h'))
    editor.setCurrentTool(key === 'v' ? 'select' : 'pan');
  else if (mod && !editor.getState().readOnly && (key === 'z' || key === 'y')) {
    if (e.shiftKey || key === 'y') editor.redo();
    else editor.undo();
  } else if (mod && clipboardCommands.has(key)) {
    if (
      key === 'c' &&
      typeof window !== 'undefined' &&
      window.getSelection()?.toString()
    )
      return false;
    const command = clipboardCommands.get(key)!;
    if (!editor.plugins.canRun(command)) return false;
    editor.plugins.run(command);
  } else return false;
  e.preventDefault();
  return true;
}
export function shortcut(editor: Editor, e: KeyboardEvent) {
  if (!isCanvasShortcut(e.nativeEvent) || e.altKey) return;
  if (editorShortcut(editor, e)) return;
  const key = e.key.toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  const {readOnly, selection} = editor.getState();
  if (mod && key === 'a') editor.selectAll();
  else if (key === 'escape') editor.select();
  else if (!mod && e.shiftKey && e.code === 'Digit1') editor.zoomToFit();
  else if (!mod && e.shiftKey && e.code === 'Digit2') editor.zoomToSelection();
  else if (!readOnly && !mod && selection.length && arrows.has(key)) {
    const [dx, dy] = arrows.get(key)!;
    const step = e.shiftKey ? 10 : 1;
    editor.moveShapes(selection, dx * step, dy * step);
  } else {
    const command = mod
      ? key === 'g'
        ? e.shiftKey
          ? 'canvas.ungroup'
          : 'canvas.group'
        : undefined
      : key === 'backspace' || key === 'delete'
        ? 'canvas.delete'
        : undefined;
    if (!command || !editor.plugins.canRun(command)) return;
    editor.plugins.run(command);
  }
  e.preventDefault();
}

const clipboardCommands = new Map([
  ['d', 'canvas.duplicate'],
  ['c', 'canvas.copy'],
  ['v', 'canvas.paste'],
]);
const arrows = new Map<string, [number, number]>([
  ['arrowup', [0, -1]],
  ['arrowdown', [0, 1]],
  ['arrowleft', [-1, 0]],
  ['arrowright', [1, 0]],
]);
