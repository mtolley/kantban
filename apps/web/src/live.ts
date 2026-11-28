/** Live updates for a Board (ADR 0009): the stream says the Board changed, and the page fetches it again. */

export type ServerEvent = { event: string; data: unknown };

/** Turns the text of a Server-Sent Events stream, as it arrives in pieces, into events. Comments are skipped. */
export function eventParser(): (chunk: string) => ServerEvent[] {
  let buffer = "";
  return (chunk) => {
    buffer += chunk.replaceAll("\r\n", "\n");
    const events: ServerEvent[] = [];
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const lines = buffer.slice(0, end).split("\n");
      buffer = buffer.slice(end + 2);
      const field = (name: string) => lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).trimStart());
      const data = field("data");
      if (data.length === 0) continue;
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(data.join("\n"));
      } catch {
        // an event whose data is not JSON still counts as an event
      }
      events.push({ event: field("event")[0] ?? "message", data: parsed });
    }
    return events;
  };
}

/** How long to wait before the nth reconnection: 1s, 2s, 4s… up to 15s. */
export const retryDelay = (attempt: number): number => Math.min(1000 * 2 ** attempt, 15_000);

/**
 * Watches a Board until `stop` is called. `onChange` is called when the stream opens or reopens and whenever
 * the Board changes, with changes that arrive together grouped into one call. `onEnded` is called if the Member
 * can no longer see the Board. The stream is read with fetch because EventSource cannot send the token (ADR 0008).
 */
export function watchBoard(boardId: string, token: string, onChange: () => void, onEnded: () => void, onConnection: (live: boolean) => void = () => {}): () => void {
  const controller = new AbortController();
  let stopped = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    clearTimeout(pending);
    pending = setTimeout(onChange, 150);
  };

  void (async () => {
    for (let attempt = 0; !stopped; attempt++) {
      try {
        const response = await fetch(`/v1/boards/${encodeURIComponent(boardId)}/events`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 404) return onEnded();
        if (response.ok && response.body !== null) {
          const parse = eventParser();
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            for (const { event } of parse(value)) {
              if (event === "accessEnded") return onEnded();
              if (event === "ready") {
                attempt = 0;
                onConnection(true);
              }
              if (event === "ready" || event === "changed") changed();
            }
          }
        }
      } catch {
        // the connection dropped, or we were stopped
      }
      if (stopped) return;
      onConnection(false);
      await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
    }
  })();

  return () => {
    stopped = true;
    clearTimeout(pending);
    controller.abort();
  };
}
