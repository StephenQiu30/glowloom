'use client';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useEffectEvent,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type {
  Editor,
  CanvasPlugin,
  ShapeUtil,
  CanvasPeer,
  CanvasActivity,
  PresenceSource,
  LayoutNode,
  CanvasProjection,
} from '../editor.js';
const EditorContext = createContext<Editor | null>(null);
const PresenceContext = createContext<PresenceSource | undefined>(undefined);
const empty: readonly never[] = [];
const none = () => empty;
const idle = () => () => {};
export function useEditor() {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error('useEditor requires a CanvasProvider');
  return editor;
}
const noActivity = () => null;

/** For participants outside CanvasProvider as well as overlays with richer peer records. */
export function usePresence<Peer extends CanvasPeer>(source: {
  subscribePresence: PresenceSource['subscribePresence'];
  getPresence: () => readonly Peer[];
  getLocalActivity?: () => CanvasActivity | null;
}) {
  const peers = useSyncExternalStore(
    source.subscribePresence,
    source.getPresence,
    none,
  );
  const localActivity = useSyncExternalStore(
    source.getLocalActivity ? source.subscribePresence : idle,
    source.getLocalActivity ?? noActivity,
    noActivity,
  );
  return {peers, localActivity};
}
export function usePeers(): readonly CanvasPeer[] {
  const presence = useContext(PresenceContext);
  return useSyncExternalStore(
    presence?.subscribePresence ?? idle,
    presence?.getPresence ?? none,
    none,
  );
}
export function useValue<T>(select: (editor: Editor) => T): T {
  const editor = useEditor();
  const read = useMemo(() => {
    let state: ReturnType<Editor['getState']> | undefined;
    let value: T;
    return () => {
      const next = editor.getState();
      if (state !== next) {
        value = select(editor);
        state = next;
      }
      return value;
    };
  }, [editor, select]);
  return useSyncExternalStore(editor.subscribe, read, read);
}
export function useCommands(location: 'canvas.toolbar' | 'canvas.contextMenu') {
  const editor = useEditor();
  const registry = editor.plugins;
  const commands = useSyncExternalStore(
    registry.subscribeCommands,
    registry.getCommands,
    registry.getCommands,
  );
  // Availability may depend on selection, permissions, view or document state.
  useValue(e => e.getState());
  return commands
    .filter(command => command.locations?.includes(location))
    .map(command => ({
      id: command.id,
      title: command.title,
      enabled: registry.canRun(command.id),
      run: () => registry.run(command.id),
    }));
}
function sameItems<T>(a: readonly T[], b: readonly T[]) {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
export type ProviderProps = {
  editor: Editor;
  plugins?: readonly CanvasPlugin[] | undefined;
  shapeUtils?: readonly ShapeUtil[] | undefined;
  presence?: PresenceSource | undefined;
  onMount?: ((editor: Editor) => void | (() => void)) | undefined;
  children?: ReactNode;
};
export function CanvasProvider({
  editor,
  plugins = empty,
  shapeUtils = empty,
  presence,
  onMount,
  children,
}: ProviderProps) {
  const active = useRef(new Map<CanvasPlugin, () => void>());
  const shapes = useRef<CanvasPlugin>({id: 'canvas:shapeUtils', nodes: empty});
  useLayoutEffect(() => {
    const installed = active.current;
    return () => {
      for (const stop of [...installed.values()].reverse()) stop();
      installed.clear();
    };
  }, [editor]);
  useLayoutEffect(() => {
    // Keep an unchanged plugin's scope alive while a sibling is toggled.
    // In particular, changing a menu must not cancel other subscriptions.
    if (!sameItems(shapes.current.nodes ?? empty, shapeUtils)) {
      shapes.current = {id: 'canvas:shapeUtils', nodes: shapeUtils};
    }
    const next = shapeUtils.length ? [shapes.current, ...plugins] : plugins;
    const wanted = new Set(next);
    if (wanted.size !== next.length) throw new Error('Duplicate plugin');
    const installed = active.current;
    for (const [plugin, stop] of [...installed].reverse()) {
      if (wanted.has(plugin)) continue;
      installed.delete(plugin);
      stop();
    }
    const added: CanvasPlugin[] = [];
    try {
      for (const plugin of next) {
        if (installed.has(plugin)) continue;
        installed.set(plugin, editor.plugins.activate(plugin));
        added.push(plugin);
      }
    } catch (error) {
      for (const plugin of added.reverse()) {
        installed.get(plugin)?.();
        installed.delete(plugin);
      }
      throw error;
    }
  }, [editor, plugins, shapeUtils]);
  const mount = useEffectEvent((instance: Editor) => onMount?.(instance));
  useLayoutEffect(() => {
    const cleanup = mount(editor);
    if (typeof cleanup === 'function') return cleanup;
  }, [editor]);
  return (
    <EditorContext.Provider value={editor}>
      <PresenceContext.Provider value={presence}>
        {children}
      </PresenceContext.Provider>
    </EditorContext.Provider>
  );
}

/** Subscribe outside the graph renderer. A pointer sample never republishes a document. */
export function useProjection<T extends LayoutNode>(
  controller: CanvasProjection<T>,
  nodes: readonly T[],
  source?: PresenceSource,
) {
  const context = useContext(PresenceContext);
  const presence = source ?? context;
  useLayoutEffect(() => controller.project(nodes), [controller, nodes]);
  useLayoutEffect(() => {
    if (!presence) return;
    const refresh = () => controller.showPreviews(presence.getPresence());
    const remove = presence.subscribePresence(refresh);
    refresh();
    return () => {
      remove();
      controller.showPeers(new Map());
    };
  }, [controller, presence]);
  useLayoutEffect(() => () => controller.dispose(), [controller]);
}
