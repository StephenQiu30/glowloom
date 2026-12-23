// Selection, drag and marquee adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/pages/canvas/project.tsx. MIT, see infinite-canvas.txt.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as Pointer,
  type RefObject,
} from 'react';
import type {
  CanvasPresence,
  CanvasProjection,
  CanvasNodeData,
  Position,
} from '../editor.js';
import {CANVAS_DRAG_THRESHOLD} from '../viewport.js';
import {CanvasNodeDragSession} from '../drag.js';
import {useEditor} from './provider.js';
import {startResize, resizedRect} from './resize-handles.js';
import {
  type CanvasResizeHandle,
  applyCanvasNodeResize,
  nodeHasResizeGeometry,
} from '../infinite-canvas/resize.js';
import {canvasNodeIndex} from '../infinite-canvas/graph-index.js';

type Drag = {
  id: number;
  start: Position;
  selection: readonly string[];
  before: readonly string[];
  translation?: CanvasNodeDragSession<CanvasNodeData>;
  resize?: ReturnType<typeof startResize>;
};
const point = (event: PointerEvent | Pointer) => ({
  x: event.clientX,
  y: event.clientY,
});
function box(start: Position, end: Position) {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x),
    height: Math.abs(start.y - end.y),
  };
}

export function useSelection(
  ref: RefObject<HTMLDivElement | null>,
  controller: CanvasProjection<CanvasNodeData>,
  presence?: CanvasPresence,
) {
  const editor = useEditor();
  const drag = useRef<Drag | null>(null);
  const [marquee, setMarquee] = useState<ReturnType<typeof box>>();
  const page = useCallback(
    (p: Position) => {
      const rect = ref.current!.getBoundingClientRect();
      return editor.screenToPage({x: p.x - rect.left, y: p.y - rect.top});
    },
    [editor, ref],
  );
  const release = useCallback(() => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    current.translation?.cancel();
    controller.release();
    setMarquee(undefined);
    if (ref.current?.hasPointerCapture?.(current.id))
      ref.current.releasePointerCapture(current.id);
    return current;
  }, [controller, ref]);
  const cancel = useCallback(() => {
    const current = release();
    if (!current) return;
    if (!current.translation && !current.resize)
      editor.select(...current.before);
    presence?.setActivity({
      kind: 'select',
      nodeIds: [...editor.getSelectedIds()],
    });
  }, [editor, presence, release]);
  function pressResize(
    e: Pointer<HTMLButtonElement>,
    node: CanvasNodeData,
    handle: CanvasResizeHandle,
  ) {
    if (
      e.button !== 0 ||
      drag.current ||
      !ref.current ||
      editor.getState().readOnly
    )
      return;
    e.stopPropagation();
    e.preventDefault();
    const resize = startResize(editor, node, handle);
    const selection = editor.getSelectedIds();
    ref.current.focus({preventScroll: true});
    ref.current.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId,
      start: point(e),
      selection,
      before: selection,
      resize,
    };
  }
  function press(e: Pointer<HTMLDivElement>, nodeId?: string) {
    if (e.button !== 0 || drag.current || !ref.current) return;
    if (
      (e.target as Element).closest(
        'input,textarea,button,select,a,[contenteditable],[data-canvas-no-pan],[data-canvas-no-zoom]',
      )
    )
      return;
    e.stopPropagation();
    e.preventDefault();
    const selection = editor.getSelectedIds();
    const next = new Set(selection);
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    let translation: Drag['translation'];
    if (nodeId) {
      if (additive && next.has(nodeId)) {
        next.delete(nodeId);
        editor.select(...next);
        return;
      }
      if (!additive && !next.has(nodeId)) next.clear();
      next.add(nodeId);
      editor.select(...next);
      if (editor.getState().readOnly) return;
      const nodes = editor.getState().nodes;
      const movedIds = new Set(next);
      for (const node of nodes)
        if (node.metadata?.groupId && next.has(node.metadata.groupId))
          movedIds.add(node.id);
      translation = new CanvasNodeDragSession({
        container: ref.current,
        nodes,
        scene: controller,
        movedIds,
        start: point(e),
        scale: editor.getCamera().k,
        snap: !e.altKey,
        gridSize: 0,
        alignmentDistance: scale => 6 / Math.max(0.25, scale),
        onPreview(positions) {
          const nodeIds = [...positions.keys()];
          presence?.setActivity({
            kind: 'move',
            nodeIds,
            origins: nodeIds.map(id => translation!.initialPositions.get(id)!),
            positions: [...positions.values()],
          });
        },
      });
    } else if (!additive) editor.select();
    ref.current.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId,
      start: point(e),
      before: selection,
      selection: nodeId || additive ? selection : [],
      ...(translation && {translation}),
    };
  }
  useEffect(() => {
    function move(event: PointerEvent, finishing = false) {
      const current = drag.current;
      if (!current || event.pointerId !== current.id || !ref.current) return;
      const {start, resize, selection, translation} = current;
      const {nodes, viewport, readOnly} = editor.getState();
      const dx = event.clientX - start.x,
        dy = event.clientY - start.y;
      const moved =
        Math.max(Math.abs(dx), Math.abs(dy)) > CANVAS_DRAG_THRESHOLD;
      if (!translation && !resize) {
        const rect = box(page(start), page(point(event)));
        const selected = new Set(selection);
        if (moved)
          for (const node of nodes) {
            if (
              rect.left < node.position.x + node.width &&
              rect.left + rect.width > node.position.x &&
              rect.top < node.position.y + node.height &&
              rect.top + rect.height > node.position.y
            )
              selected.add(node.id);
          }
        setMarquee(moved ? rect : undefined);
        editor.select(...selected);
        return;
      }
      if (readOnly) {
        cancel();
        return;
      }
      if (resize && !moved) {
        controller.release();
        presence?.setActivity({
          kind: 'select',
          nodeIds: [...editor.getSelectedIds()],
        });
        return;
      }
      if (resize) {
        const {node, initial: geometry} = resize;
        const latest = canvasNodeIndex(nodes).get(node.id)?.node;
        if (
          !latest ||
          latest.type !== node.type ||
          !nodeHasResizeGeometry(latest, geometry)
        ) {
          cancel();
          return;
        }
        const rect = resizedRect(resize, dx / viewport.k, dy / viewport.k);
        const next = applyCanvasNodeResize(latest, rect);
        controller.resize(next);
        presence?.setActivity({
          kind: 'resize',
          nodeIds: [node.id],
          origins: [node.position],
          positions: [next.position],
          resize: {
            width: rect.width,
            height: rect.height,
            originWidth: node.width,
            originHeight: node.height,
          },
        });
        return {rect, id: node.id, changed: next !== latest};
      }
      if (!translation) return;
      const index = canvasNodeIndex(nodes);
      for (const [id, origin] of translation.initialPositions) {
        const node = index.get(id)?.node;
        if (
          !node ||
          node.position.x !== origin.x ||
          node.position.y !== origin.y
        ) {
          cancel();
          return;
        }
      }
      translation.refresh(nodes);
      if (!finishing) {
        translation.move(point(event), viewport.k, !event.altKey);
        return;
      }
      const positions = translation.finish(
        point(event),
        viewport.k,
        !event.altKey,
      );
      if (!positions?.size) return;
      const id = positions.keys().next().value!;
      const origin = translation.initialPositions.get(id)!;
      const target = positions.get(id)!;
      return {dx: target.x - origin.x, dy: target.y - origin.y};
    }
    function onMove(event: PointerEvent) {
      move(event);
    }
    function finish(event: PointerEvent) {
      const current = drag.current;
      if (!current || event.pointerId !== current.id) return;
      if (event.type === 'lostpointercapture' && event.target !== ref.current)
        return;
      if (event.type !== 'pointerup') {
        cancel();
        return;
      }
      const delta = move(event, true);
      if (!drag.current) return;
      drag.current = null;
      try {
        if (delta && 'rect' in delta) {
          if (delta.changed) editor.updateShape(delta.id, delta.rect);
        } else if (delta && current.translation && (delta.dx || delta.dy)) {
          editor.moveShapes(
            [...current.translation.initialPositions.keys()],
            delta.dx,
            delta.dy,
          );
        }
      } finally {
        controller.release();
        setMarquee(undefined);
        presence?.setActivity({
          kind: 'select',
          nodeIds: [...editor.getSelectedIds()],
        });
      }
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.isComposing) cancel();
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('lostpointercapture', finish);
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('lostpointercapture', finish);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', cancel);
      // The room and its awareness may already be closed by useSync.
      // Only a live cancellation (Escape, blur or pinch) restores selection.
      release();
    };
  }, [editor, controller, page, ref, cancel, presence, release]);
  return {
    press,
    pressResize,
    marquee,
    page,
    input: {
      onPointerOwnerChange: ignoreOwner,
      hasGraphGesture: () => !!drag.current,
      claimPinch: () => {
        cancel();
        return true;
      },
      rejectPress: () => {},
    },
  };
}
function ignoreOwner() {}
