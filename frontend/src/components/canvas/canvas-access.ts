import { reconnectDelay } from "@glowloom/canvas";
import { RequestError, isRequestCancellation } from "@/lib/request";
export class CanvasAccess {
  constructor(
    private readonly host: {
      renew: (signal: AbortSignal) => Promise<void>;
      active: () => boolean;
      suspend: () => void;
      disconnect: () => void;
      connect: () => void;
      revoked: () => void;
      message: (message: string) => void;
    },
  ) {}
  private disposed = true;
  private renewal: AbortController | null = null;
  private renewalTimer?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private restriction = 0;
  online = false;
  permitted = false;
  private joinOverCapacity = false;
  get renewing() {
    return !!this.renewal;
  }
  start() {
    this.disposed = false;
    this.joinOverCapacity = false;

    window.addEventListener("online", this.resume);
    window.addEventListener("pageshow", this.restored);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibility);
    }
  }
  stop() {
    this.disposed = true;
    this.online = this.permitted = false;
    this.restriction++;
    clearTimeout(this.renewalTimer);
    this.renewal?.abort();
    this.renewal = null;
    window.removeEventListener("online", this.resume);
    window.removeEventListener("pageshow", this.restored);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibility);
    }
  }
  private restrict() {
    this.restriction++;
    this.permitted = false;
    this.host.suspend();
  }
  observe(write: boolean | undefined) {
    if (write === false) this.restrict();
    const atArrival = this.restriction;
    return () => write === true && this.restriction === atArrival;
  }
  disconnected() {
    this.restriction++;
    this.online = false;
  }
  connected(write: boolean) {
    this.online = true;
    this.permitted = write;
    this.failures = 0;
  }
  capacityExceeded() {
    this.joinOverCapacity = true;
    clearTimeout(this.renewalTimer);
  }
  resume = () => {
    if (!this.online && !this.disposed && !this.host.active()) {
      this.failures = 0;
      void this.restartSession(true);
    }
  };
  private handleVisibility = () => {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      this.resume();
    }
  };
  private restored = (event: PageTransitionEvent) => {
    if (event.persisted) this.renewAccess();
  };
  renewAccess() {
    this.online = false;
    this.restrict();
    void this.restartSession(true);
  }
  scheduleRenewal() {
    if (this.disposed || this.joinOverCapacity) return;
    clearTimeout(this.renewalTimer);
    // Only a retired provider or a failed credential renewal reaches this path.
    this.failures = Math.min(this.failures + 1, 5);
    const hidden =
      typeof document !== "undefined" && document.visibilityState === "hidden";
    const delay = hidden
      ? reconnectDelay(this.failures, 10000, 120000)
      : reconnectDelay(this.failures, 1000, 30000);
    this.renewalTimer = setTimeout(() => void this.restartSession(true), delay);
  }
  retryCapacity() {
    if (!this.joinOverCapacity) return false;
    this.joinOverCapacity = false;
    void this.restartSession(false);
    return true;
  }
  private async restartSession(renew: boolean) {
    if (this.disposed || this.renewal || this.joinOverCapacity) return;
    clearTimeout(this.renewalTimer);
    this.disconnected();
    this.host.disconnect();
    if (!renew) return this.host.connect();

    const abort = new AbortController();
    this.renewal = abort;
    try {
      await this.host.renew(abort.signal);
    } catch (cause) {
      if (this.disposed || abort.signal.aborted) return;
      if (
        isRequestCancellation(cause) ||
        (cause instanceof Error && cause.name === "AbortError")
      )
        return;
      if (cause instanceof RequestError && [403, 404].includes(cause.status)) {
        this.host.revoked();
        return;
      }
      this.permitted = false;
      this.host.message(cause instanceof Error ? cause.message : "请重新登录");
      const retryable =
        !(cause instanceof RequestError) ||
        cause.status === 0 ||
        cause.status >= 500 ||
        [408, 429].includes(cause.status);
      if (retryable) this.scheduleRenewal();
      return;
    } finally {
      if (this.renewal === abort) this.renewal = null;
    }
    if (!this.disposed && !abort.signal.aborted) this.host.connect();
  }
}
