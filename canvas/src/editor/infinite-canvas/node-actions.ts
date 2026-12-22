// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/lib/canvas/node-actions.ts and clipboard.ts.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import type {Editor, CanvasPlugin, CanvasGraph} from '../editor.js';
import {canGroupSelectedNodes, canUngroupSelectedNodes} from './groups.js';

function editableSelection(editor: Editor) {
  const {readOnly, selection} = editor.getState();
  return !readOnly && selection.length > 0;
}

// Register only in the standalone editor. The production workspace supplies
// domain-specific commands and retains its own clipboard and admission checks.
export function canvasNodeActions(): CanvasPlugin {
  let fragment: CanvasGraph | undefined;
  const locations = ['canvas.contextMenu'] as const;
  return {
    id: 'canvas:nodeActions',
    setup: () => () => {
      fragment = undefined;
    },
    commands: [
      {
        id: 'canvas.group',
        title: '编组',
        locations,
        enabled: editor =>
          editableSelection(editor) &&
          canGroupSelectedNodes(
            new Set(editor.getSelectedIds()),
            editor.getState().nodes,
          ),
        run: editor => editor.groupShapes(),
      },
      {
        id: 'canvas.ungroup',
        title: '解组',
        locations,
        enabled: editor =>
          editableSelection(editor) &&
          canUngroupSelectedNodes(
            new Set(editor.getSelectedIds()),
            editor.getState().nodes,
          ),
        run: editor => editor.ungroupShapes(),
      },
      {
        id: 'canvas.duplicate',
        title: '创建副本',
        locations,
        enabled: editableSelection,
        run: editor => editor.duplicateShapes(),
      },
      {
        id: 'canvas.copy',
        title: '复制',
        locations,
        enabled: editor => !!editor.getSelectedIds().length,
        run(editor) {
          fragment = editor.copyShapes();
        },
      },
      {
        id: 'canvas.paste',
        title: '粘贴',
        locations,
        enabled: editor => !editor.getState().readOnly && !!fragment,
        run(editor) {
          if (!fragment) return;
          editor.pasteShapes(fragment);
          fragment = editor.copyShapes();
        },
      },
      {
        id: 'canvas.delete',
        title: '删除',
        locations,
        enabled: editableSelection,
        run: editor => editor.deleteShapes(),
      },
    ],
  };
}
