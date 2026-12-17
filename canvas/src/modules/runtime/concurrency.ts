interface Waiter {
  resolve: (release: (() => void) | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ConcurrencyGate {
  private active = 0;
  private readonly waiters: Waiter[] = [];

  constructor(
    readonly maxConcurrent: number,
    readonly maxQueued = 32,
    readonly defaultQueueTimeoutMs = 500,
  ) {
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error('INVALID_MAX_CONCURRENT');
    }
    if (!Number.isSafeInteger(maxQueued) || maxQueued < 0) {
      throw new Error('INVALID_MAX_QUEUED');
    }
  }

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiters.length;
  }

  tryAcquire(): (() => void) | null {
    if (this.active >= this.maxConcurrent) return null;
    this.active += 1;
    return this.makeRelease();
  }

  acquire(
    timeoutMs = this.defaultQueueTimeoutMs,
  ): Promise<(() => void) | null> {
    const immediate = this.tryAcquire();
    if (immediate) return Promise.resolve(immediate);
    if (this.maxQueued === 0 || this.waiters.length >= this.maxQueued) {
      return Promise.resolve(null);
    }
    return new Promise<(() => void) | null>(resolve => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          resolve(null);
        }, timeoutMs),
      };
      waiter.timer.unref?.();
      this.waiters.push(waiter);
    });
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve(this.makeRelease());
        return;
      }
      this.active -= 1;
    };
  }
}
