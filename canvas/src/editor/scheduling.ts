export const syncInterval = 1000 / 30;

// One timer per room. Read the latest volatile state only when sending.
export function createPresenceScheduler(send: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    schedule(delay = syncInterval) {
      timer ??= setTimeout(() => {
        timer = undefined;
        send();
      }, Math.ceil(delay));
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

export function reconnectDelay(failures: number, base = 200, cap = 5000) {
  return Math.round(
    Math.min(cap, base * 2 ** failures) * (0.8 + Math.random() * 0.2),
  );
}
