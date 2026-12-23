'use client';
import type {SyncState} from '../sync.js';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react';
import {
  CanvasProjection,
  visibleCanvas,
  createEditor,
  toShape,
  type CanvasNodeData,
  type CanvasStore,
  type CanvasPresence,
  type Editor,
  type Position,
} from '../editor.js';
import {InfiniteCanvas, type InfiniteCanvasProps} from './infinite-canvas.js';
import {
  CanvasProvider,
  useEditor,
  useValue,
  useProjection,
  type ProviderProps,
} from './provider.js';
import {PeerLayer} from './peers.js';
export {PeerOutline} from './peers.js';
export {
  type PeerCursor,
  cursorMetrics,
  visibleNode,
  layoutCursorLabels,
} from './cursor-layout.js';
import {ShapeResizeHandles} from './resize-handles.js';
export {resizeHandleLayout} from './resize-handles.js';
import {useSelection} from './use-selection.js';
import {ShapeFrame} from './shape-frame.js';
import {TextShape, DefaultToolbar} from './default-ui.js';
export {TextShape, DefaultToolbar};
import {shortcut} from './shortcuts.js';
export {editorShortcut} from './shortcuts.js';
import {
  DefaultContextMenu,
  ContextMenuLayer,
  type ContextMenuProps,
} from './context-menu.js';
export {DefaultContextMenu, type ContextMenuProps};
import {canvasNodeActions} from '../infinite-canvas/node-actions.js';

export {
  useEditor,
  usePresence,
  usePeers,
  useValue,
  useCommands,
  type ProviderProps,
  CanvasProvider,
  useProjection,
} from './provider.js';
export {
  isImeComposing,
  hasCanvasOverlay,
  isCanvasKeyboardTarget,
  isCanvasShortcut,
} from './keyboard.js';
export {
  type MinimapProjection,
  type CanvasBackgroundMode,
  type CanvasViewportInput,
  type InfiniteCanvasProps,
  InfiniteCanvas,
} from './infinite-canvas.js';
export {ShapeFrame} from './shape-frame.js';

export type CanvasProps = Omit<ProviderProps, 'editor' | 'presence'> & {
  editor?: Editor;
  store?: CanvasStore | SyncState;
  presence?: CanvasPresence | undefined;
  hideUi?: boolean;
  label?: string;
  backgroundMode?: InfiniteCanvasProps['backgroundMode'];
  components?: {
    renderStage?: (Viewport: typeof InfiniteCanvas) => React.ReactNode;
    Toolbar?: ComponentType | null;
    ContextMenu?: ComponentType<ContextMenuProps> | null;
    InFrontOfCanvas?: ComponentType;
    OnTheCanvas?: ComponentType;
  };
};
export function Canvas(props: CanvasProps) {
  const {store} = props;
  if (props.editor && store) throw new Error('Pass either editor or store');
  if (store && 'status' in store) {
    if (store.status === 'loading') return <span role="status">正在同步</span>;
    if (store.status === 'error')
      return (
        <button type="button" onClick={store.retry}>
          重新连接
        </button>
      );
    return (
      <MountedCanvas
        {...props}
        store={store.store}
        presence={props.presence ?? store.presence}
      />
    );
  }
  return <MountedCanvas {...props} store={store} />;
}
function MountedCanvas({
  editor: provided,
  store,
  plugins,
  shapeUtils,
  onMount,
  presence,
  children,
  ...props
}: Omit<CanvasProps, 'store'> & {store: CanvasStore | undefined}) {
  const editor = useMemo(
    () => provided ?? (store ? createEditor({store}) : createEditor()),
    [provided, store],
  );
  const [actions] = useState(canvasNodeActions);
  return (
    <CanvasProvider
      editor={editor}
      plugins={
        props.components?.renderStage
          ? (plugins ?? [])
          : [actions, ...(plugins ?? [])]
      }
      shapeUtils={shapeUtils}
      presence={presence}
      onMount={onMount}
    >
      {props.components?.renderStage ? (
        props.components.renderStage(InfiniteCanvas)
      ) : (
        <Stage {...props} presence={presence} />
      )}
      {children}
    </CanvasProvider>
  );
}
const layer = (node: CanvasNodeData) => (node.type === 'group' ? 0 : 1);
function Connection({
  from,
  to,
  controller,
}: {
  from: string;
  to: string;
  controller: CanvasProjection<CanvasNodeData>;
}) {
  const path = useRef<SVGPathElement>(null);
  useLayoutEffect(
    () =>
      controller.watch([from, to], () => {
        const source = controller.getNode(from),
          target = controller.getNode(to);
        path.current?.setAttribute(
          'd',
          source && target ? controller.path(source, target) : '',
        );
      }),
    [controller, from, to],
  );
  return (
    <path
      ref={path}
      stroke="currentColor"
      strokeOpacity=".55"
      fill="none"
      vectorEffect="non-scaling-stroke"
    />
  );
}
function Stage({
  presence,
  components = {},
  hideUi = false,
  label = '无限画布',
  backgroundMode = 'lines',
}: CanvasProps) {
  const editor = useEditor();
  const {nodes, connections, selection, viewport, readOnly, tool} = useValue(
    e => e.getState(),
  );
  const selected = useMemo(() => new Set(selection), [selection]);
  const [size, setSize] = useState<{width: number; height: number}>();
  const visible = useMemo(
    () =>
      size
        ? visibleCanvas({nodes, connections, selection, viewport}, size)
        : {nodes: [], connections: []},
    [nodes, connections, selection, viewport, size],
  );
  const ref = useRef<HTMLDivElement>(null);
  const [controller] = useState(() => new CanvasProjection<CanvasNodeData>());
  useProjection(controller, nodes);
  const {press, pressResize, page, marquee, guides, input} = useSelection(
    ref,
    controller,
    presence,
  );
  const registry = editor.plugins.nodes;
  useSyncExternalStore(
    registry.subscribe,
    registry.getVersion,
    registry.getVersion,
  );
  useLayoutEffect(() => {
    const container = ref.current!;
    const update = () => {
      const width = container.clientWidth,
        height = container.clientHeight;
      editor.updateViewportSize(width, height);
      setSize(previous =>
        previous?.width === width && previous.height === height
          ? previous
          : {width, height},
      );
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, [editor]);
  useLayoutEffect(() => {
    presence?.setActivity(
      selection.length ? {kind: 'select', nodeIds: [...selection]} : null,
    );
  }, [selection, presence]);
  useLayoutEffect(
    () => () => {
      presence?.setActivity(null);
      presence?.setCursor(null);
    },
    [presence],
  );
  const {
    Toolbar = DefaultToolbar,
    ContextMenu = DefaultContextMenu,
    InFrontOfCanvas,
    OnTheCanvas,
  } = components;
  const [menu, setMenu] = useState<{
    editor: Editor;
    offset: Position;
    nodeId: string | undefined;
    point: Position;
  }>();
  const closeMenu = useCallback(() => {
    setMenu(undefined);
    const viewport = ref.current;
    if (
      viewport?.ownerDocument.activeElement?.closest('[role="menu"]')
        ?.parentElement === viewport?.parentElement
    )
      viewport?.focus({preventScroll: true});
  }, []);
  return (
    <div
      style={{
        position: 'relative',
        height: '100%',
        width: '100%',
        isolation: 'isolate',
      }}
    >
      <InfiniteCanvas
        label={label}
        containerRef={ref}
        viewport={viewport}
        tool={tool}
        backgroundMode={backgroundMode}
        input={input}
        onPointerMove={event =>
          presence?.setCursor(page({x: event.clientX, y: event.clientY}))
        }
        onPointerLeave={() => presence?.setCursor(null)}
        onContextMenu={event => {
          if (
            !ContextMenu ||
            hideUi ||
            event.defaultPrevented ||
            input.hasGraphGesture()
          )
            return;
          const target = event.target as Element;
          if (
            target.closest(
              'input,textarea,select,a,button,[contenteditable],[data-canvas-no-zoom]',
            )
          )
            return;
          event.preventDefault();
          const nodeId =
            target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId;
          if (!nodeId) editor.select();
          else if (!editor.getSelectedIds().includes(nodeId))
            editor.select(nodeId);
          const rect = ref.current!.getBoundingClientRect();
          const offset = {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
          };
          setMenu({editor, nodeId, offset, point: editor.screenToPage(offset)});
        }}
        onKeyDown={event => {
          if (!input.hasGraphGesture()) shortcut(editor, event);
        }}
        onViewportChange={next => editor.setCamera(next)}
        onBackgroundPointerDown={event => press(event)}
        onCanvasDeselect={() => editor.select()}
      >
        <svg
          aria-hidden
          style={{
            position: 'absolute',
            overflow: 'visible',
            pointerEvents: 'none',
            width: 1,
            height: 1,
          }}
        >
          {visible.connections.map(c => (
            <Connection
              key={c.id}
              from={c.fromNodeId}
              to={c.toNodeId}
              controller={controller}
            />
          ))}
        </svg>
        {visible.nodes.map(node => {
          const shape = toShape(node);
          const Content =
            registry.getNodeDefinition(node.type)?.component ??
            (node.type === 'text' ? TextShape : undefined);
          const isSelected = selected.has(node.id);
          return (
            <ShapeFrame
              key={node.id}
              controller={controller}
              id={node.id}
              layer={layer}
            >
              <div
                data-node-id={node.id}
                data-node-selected={isSelected}
                tabIndex={-1}
                onPointerDown={event => press(event, node.id)}
                style={{
                  width: '100%',
                  height: '100%',
                  pointerEvents: 'auto',
                  position: 'relative',
                  boxSizing: 'border-box',
                  outline: isSelected
                    ? `${2 / viewport.k}px solid Highlight`
                    : 'none',
                }}
              >
                {Content ? (
                  <Content
                    shape={shape}
                    editor={editor}
                    isSelected={isSelected}
                    readOnly={readOnly}
                  />
                ) : (
                  <div
                    style={{
                      padding: 8,
                      height: '100%',
                      boxSizing: 'border-box',
                      border: '1px solid currentColor',
                    }}
                  >
                    {String(shape.props.text ?? shape.title)}
                  </div>
                )}
                {isSelected &&
                  selection.length === 1 &&
                  !readOnly &&
                  tool === 'select' &&
                  registry.getNodeDefinition(node.type)?.canResize !==
                    false && (
                    <ShapeResizeHandles
                      editor={editor}
                      node={node}
                      scale={viewport.k}
                      onPress={pressResize}
                    />
                  )}
              </div>
            </ShapeFrame>
          );
        })}
        {marquee && (
          <div
            data-canvas-marquee=""
            style={{
              ...marquee,
              position: 'absolute',
              border: '1px solid Highlight',
              background: 'color-mix(in srgb, Highlight 12%, transparent)',
              pointerEvents: 'none',
              zIndex: 3,
            }}
          />
        )}
        {guides.map(g => (
          <div
            key={g.axis + g.position}
            style={{
              position: 'absolute',
              pointerEvents: 'none',
              background: 'Highlight',
              zIndex: 4,
              ...(g.axis === 'x'
                ? {
                    left: g.position,
                    top: g.start,
                    width: 1 / viewport.k,
                    height: g.end - g.start,
                  }
                : {
                    top: g.position,
                    left: g.start,
                    height: 1 / viewport.k,
                    width: g.end - g.start,
                  }),
            }}
          />
        ))}
        {OnTheCanvas && <OnTheCanvas />}
        <PeerLayer
          self={presence?.actorId}
          controller={controller}
          viewport={viewport}
          size={size}
          nodes={visible.nodes}
        />
      </InfiniteCanvas>
      {InFrontOfCanvas && <InFrontOfCanvas />}
      {!hideUi && Toolbar && <Toolbar />}
      {!hideUi && ContextMenu && menu?.editor === editor && (
        <ContextMenuLayer
          content={ContextMenu}
          offset={menu.offset}
          nodeId={menu.nodeId}
          point={menu.point}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
export {mountCanvas} from './mount.js';
