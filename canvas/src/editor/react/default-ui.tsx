'use client';
// The zoom control and its range follow Infinite Canvas @ 1eff1c6,
// packages/workbench/src/components/canvas/builtin-zoom-controls.tsx.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import {useState, type CSSProperties} from 'react';
import {
  CANVAS_MIN_SCALE,
  CANVAS_MAX_SCALE,
  type ShapeProps,
} from '../editor.js';
import {useCommands, useEditor, useValue} from './provider.js';

const bar: CSSProperties = {
  position: 'absolute',
  zIndex: 10,
  top: 12,
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  padding: 4,
  width: 'max-content',
  maxWidth: 'calc(100% - 24px)',
  overflowX: 'auto',
  boxSizing: 'border-box',
  background: 'Canvas',
  color: 'CanvasText',
  boxShadow: '0 2px 8px #0001',
  border: '1px solid color-mix(in srgb, CanvasText 15%, transparent)',
  borderRadius: 10,
  font: '13px system-ui,sans-serif',
};
const action: CSSProperties = {
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
  whiteSpace: 'nowrap',
  padding: '7px 9px',
  font: 'inherit',
  cursor: 'pointer',
};
const active: CSSProperties = {
  ...action,
  background: 'color-mix(in srgb, CanvasText 10%, transparent)',
};
const disabled: CSSProperties = {...action, opacity: 0.4, cursor: 'default'};

export function CommandButtons({
  location,
  onClose,
}: {
  location: 'canvas.toolbar' | 'canvas.contextMenu';
  onClose?: () => void;
}) {
  const commands = useCommands(location);
  const [error, setError] = useState('');
  const menu = location === 'canvas.contextMenu';
  return (
    <>
      {commands.map(command => (
        <button
          type="button"
          role={menu ? 'menuitem' : undefined}
          key={command.id}
          style={{...(command.enabled ? action : disabled), textAlign: 'start'}}
          disabled={!command.enabled}
          onClick={async () => {
            setError('');
            try {
              const result = command.run();
              if (
                result &&
                typeof (result as Promise<unknown>).then === 'function'
              )
                await result;
              onClose?.();
            } catch {
              setError(command.title + '未完成');
            }
          }}
        >
          {command.title}
        </button>
      ))}
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function DefaultToolbar() {
  const editor = useEditor();
  const {tool, viewport, readOnly, canUndo, canRedo} = useValue(e =>
    e.getState(),
  );

  function addText() {
    const id = crypto.randomUUID();
    const center = editor.getViewportCenter();
    editor
      .createShape({
        id,
        type: 'text',
        title: '文本',
        x: center.x - 120,
        y: center.y - 70,
        width: 240,
        height: 140,
      })
      .setCurrentTool('select')
      .select(id);
  }
  return (
    <div role="group" aria-label="画布工具" style={bar}>
      <button
        type="button"
        style={tool === 'select' ? active : action}
        aria-pressed={tool === 'select'}
        title="选择 (V)"
        onClick={() => editor.setCurrentTool('select')}
      >
        选择
      </button>
      <button
        type="button"
        style={tool === 'pan' ? active : action}
        aria-pressed={tool === 'pan'}
        title="平移 (H)"
        onClick={() => editor.setCurrentTool('pan')}
      >
        平移
      </button>
      {!readOnly && (
        <>
          <button type="button" style={action} onClick={addText}>
            ＋ 文本
          </button>
          <button
            type="button"
            style={canUndo ? action : disabled}
            disabled={!canUndo}
            onClick={editor.undo}
          >
            撤销
          </button>
          <button
            type="button"
            style={canRedo ? action : disabled}
            disabled={!canRedo}
            onClick={editor.redo}
          >
            重做
          </button>
        </>
      )}
      <CommandButtons location="canvas.toolbar" />
      <button type="button" style={action} onClick={() => editor.zoomToFit()}>
        适应
      </button>
      <input
        type="range"
        style={{width: 76, flexShrink: 0}}
        aria-label="放大或缩小画布"
        min={CANVAS_MIN_SCALE * 100}
        max={CANVAS_MAX_SCALE * 100}
        value={Math.round(viewport.k * 100)}
        onChange={event => editor.setZoom(Number(event.target.value) / 100)}
      />
      <button
        style={action}
        type="button"
        title="重置缩放"
        onClick={() => editor.setZoom(1)}
      >
        {Math.round(viewport.k * 100)}%
      </button>
    </div>
  );
}
export function TextShape({editor, shape, readOnly}: ShapeProps) {
  return (
    <div
      style={{
        height: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: 12,
        background: 'Canvas',
        color: 'CanvasText',
        border: '1px solid color-mix(in srgb, CanvasText 25%, transparent)',
        borderRadius: 5,
      }}
    >
      <span style={{font: '12px system-ui', opacity: 0.65, cursor: 'grab'}}>
        {shape.title}
      </span>
      <textarea
        aria-label={shape.title}
        readOnly={readOnly}
        placeholder={readOnly ? '' : '输入文本'}
        style={{
          font: '16px/1.5 system-ui',
          flex: 1,
          minHeight: 0,
          width: '100%',
          resize: 'none',
          color: 'inherit',
          border: 'none',
          background: 'transparent',
          userSelect: 'text',
        }}
        value={String(shape.props.text ?? '')}
        onFocus={() => editor.select(shape.id)}
        onChange={e =>
          editor.updateShape(shape.id, {props: {text: e.target.value}})
        }
      />
    </div>
  );
}
