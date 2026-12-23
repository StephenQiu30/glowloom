import type * as Y from 'yjs';
import type {CanvasTextDraft, NodeTextBinding} from '../../types/model.js';
import {nodeTextBinding} from '../document/model.js';

type Reader = () => CanvasTextDraft | null;

export class CanvasTextBindings {
  private readonly bindings = new WeakMap<Y.XmlFragment, NodeTextBinding>();
  private readonly readers = new Map<string, Reader>();

  constructor(
    private readonly session: {
      doc: Y.Doc;
      closed: boolean;
      setTextDraft(id: string, draft: CanvasTextDraft | null): void;
    },
  ) {}

  bind = (id: string): NodeTextBinding | undefined => {
    const {doc, closed} = this.session;
    if (closed) return;
    try {
      const binding = nodeTextBinding(doc, id);
      const cached = this.bindings.get(binding.fragment);
      if (cached) return cached;
      const isAttached = () => {
        if (this.session.closed || this.session.doc !== doc) return false;
        try {
          return nodeTextBinding(doc, id).fragment === binding.fragment;
        } catch {
          return false;
        }
      };
      const result: NodeTextBinding = {
        ...binding,
        isAttached,
        protectDraft: draft => {
          if (isAttached()) this.session.setTextDraft(id, draft);
        },
        registerDraftReader: read => {
          if (!isAttached()) return () => {};
          const reader = () => read();
          this.readers.set(id, reader);
          return () => {
            if (this.readers.get(id) === reader) this.readers.delete(id);
          };
        },
      };
      this.bindings.set(binding.fragment, result);
      return result;
    } catch {
      return undefined;
    }
  };

  hasDraft() {
    return [...this.readers.values()].some(read => read() !== null);
  }

  capture() {
    const failures: unknown[] = [];
    for (const [id, read] of this.readers) {
      try {
        this.session.setTextDraft(id, read());
      } catch (cause) {
        failures.push(cause);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, '读取本机文字草稿失败');
  }

  clear() {
    this.readers.clear();
  }
}
