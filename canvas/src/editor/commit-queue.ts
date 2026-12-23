import type {CanvasGraphShape} from '../../types/model.js';
import type {CollaborationSession} from '../../types/session.js';

type CommitHost<G extends CanvasGraphShape> = {
  state: () => {
    session: CollaborationSession<G> | null;
    online: boolean;
    writable: boolean;
    paused: boolean;
    replacing: boolean;
  };
  replace: () => Promise<void>;
  idle: (session: CollaborationSession<G>) => Promise<void>;
  accepted: (session: CollaborationSession<G>) => void;
  failed: (session: CollaborationSession<G>, error: unknown) => Promise<void>;
  render: () => void;
};

/** Coalesce local changes. Only the session freezes, queries or resends updates. */
export class CanvasCommitQueue<G extends CanvasGraphShape> {
  private scheduled = false;
  private running = false;
  constructor(private readonly host: CommitHost<G>) {}
  get busy() {
    return this.running;
  }
  schedule = () => {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      void this.drain();
    });
  };
  private async drain() {
    const host = this.host;
    const {session, online, writable, paused, replacing} = host.state();
    if (this.running || !session || !online) return;
    if (replacing) return host.replace();
    if (
      paused ||
      (!writable && !session.inFlight) ||
      session.status === 'REJECTED'
    )
      return;
    if (!session.inFlight && !session.pending.length) {
      await host.idle(session);
      if (host.state().session === session) host.render();
      return;
    }
    if (!session.inFlight && Object.keys(session.textDrafts).length) return;
    this.running = true;
    let completed = false;
    try {
      await session.flush({queryOnly: !writable || !!session.sealed});
      completed = true;
      if (host.state().session === session) host.accepted(session);
    } catch (error) {
      if (host.state().session === session) await host.failed(session, error);
    } finally {
      this.running = false;
      const current = host.state();
      if (current.session === session) {
        host.render();
        if (current.replacing || (completed && session.status === 'DIRTY'))
          this.schedule();
      } else if (current.session) this.schedule();
    }
  }
}
