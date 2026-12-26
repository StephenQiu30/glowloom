let decoderLibrary: Promise<typeof import("mediabunny")> | undefined;

/** Stream only the ranges required by the sink. One preview owns one disposable input. */
export async function openTimelineDecoder(url: string, signal: AbortSignal) {
  const library = await (decoderLibrary ??= import("mediabunny"));
  const { Input, UrlSource, ALL_FORMATS } = library;
  signal.throwIfAborted();
  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(url, {
      maxCacheSize: 2 * 1024 * 1024,
      parallelism: 1,
      handleUnhandledError: () => dispose(),
      getRetryDelay: (attempts) => (attempts < 2 ? 0.5 : null),
    }),
  });
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    input.dispose();
  };
  signal.addEventListener("abort", dispose, { once: true });
  function read<T>(pending: Promise<T>, late?: (value: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let finished = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancelled);
      };
      const fail = (error: unknown) => {
        if (finished) return;
        finished = true;
        cleanup();
        dispose();
        reject(error);
      };
      const cancelled = () => fail(signal.reason ?? new Error("cancelled"));
      const timer = setTimeout(
        () => fail(new Error("Timeline preview read timed out")),
        30000,
      );
      signal.addEventListener("abort", cancelled, { once: true });
      void pending.then((value) => {
        if (finished) {
          late?.(value);
          return;
        }
        finished = true;
        cleanup();
        resolve(value);
      }, fail);
      if (signal.aborted) cancelled();
    });
  }
  return {
    input,
    library,
    read,
    close() {
      signal.removeEventListener("abort", dispose);
      dispose();
    },
  };
}
