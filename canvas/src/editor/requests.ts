/** Correlate host replies without treating provider sync as a durable receipt. */
export class CanvasRequests<T> {
  private readonly pending = new Map<
    string,
    {
      resolve: (value: T) => void;
      reject: (cause: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  get size() {
    return this.pending.size;
  }
  has(id: string) {
    return this.pending.has(id);
  }
  request(
    id: string,
    send: () => void,
    timeoutMs: number,
    timeout: () => Error,
  ): Promise<T> {
    if (this.pending.has(id))
      return Promise.reject(new Error('Duplicate canvas request'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.reject(id, timeout()), timeoutMs);
      this.pending.set(id, {resolve, reject, timer});
      try {
        send();
      } catch (error) {
        this.reject(id, error);
      }
    });
  }
  private take(id: string) {
    const entry = this.pending.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
    }
    return entry;
  }
  resolve(id: string, value: T) {
    const entry = this.take(id);
    entry?.resolve(value);
    return !!entry;
  }
  reject(id: string, cause: unknown) {
    this.take(id)?.reject(cause);
  }
  cancel(cause: Error) {
    for (const id of this.pending.keys()) this.reject(id, cause);
  }
}
