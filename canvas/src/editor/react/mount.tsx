'use client';
import {useLayoutEffect, useRef} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import type {Editor, Shape, ShapeProps} from '../editor.js';
import {Canvas} from './canvas.js';

/** Imperative hosts use the same React stage; the caller retains the editor. */
export function mountCanvas(
  container: HTMLElement,
  editor: Editor,
  renderers: Record<string, (shape: Shape) => HTMLElement>,
) {
  const root = createRoot(container);
  const shapeUtils = Object.entries(renderers).map(([type, render]) => ({
    type,
    component: function DomShape({shape}: ShapeProps) {
      const ref = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => {
        const node = render(shape);
        ref.current!.replaceChildren(node);
        return () => node.remove();
      }, [shape]);
      return <div ref={ref} style={{height: '100%'}} />;
    },
  }));
  flushSync(() =>
    root.render(<Canvas hideUi editor={editor} shapeUtils={shapeUtils} />),
  );
  return {
    getCamera: () => editor.getCamera(),
    screenToPage: editor.screenToPage.bind(editor),
    zoomToFit: editor.zoomToFit.bind(editor),
    dispose: () => root.unmount(),
  };
}
