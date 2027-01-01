export interface ServerEvent {
  id: string;
  event: string;
  data: unknown;
}

export async function readServerEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: ServerEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";

  const dispatchFrame = (frame: string) => {
    let id = "";
    let event = "message";
    const data: string[] = [];
    for (const line of frame.split("\n")) {
      if (line.startsWith("id:")) id = line.slice(3).trimStart();
      else if (line.startsWith("event:")) event = line.slice(6).trimStart();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.join("\n"));
    } catch {
      // Ignore malformed SSE JSON payload frames.
      return;
    }
    onEvent({ id, event, data: parsed });
  };

  const drainFrames = (flush = false) => {
    let end: number;
    while ((end = pending.indexOf("\n\n")) >= 0) {
      const frame = pending.slice(0, end);
      pending = pending.slice(end + 2);
      dispatchFrame(frame);
    }
    if (flush && pending.trim().length > 0) {
      const tail = pending;
      pending = "";
      dispatchFrame(tail);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        const tail = decoder.decode();
        if (tail) pending = (pending + tail).replace(/\r\n/g, "\n");
        drainFrames(true);
        break;
      }
      pending = (pending + decoder.decode(value, { stream: true })).replace(
        /\r\n/g,
        "\n",
      );
      if (pending.length > 1048576) {
        throw new Error("Event frame exceeds limit");
      }
      drainFrames();
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
