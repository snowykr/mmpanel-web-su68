// The protocol transcript is fed one line per HID frame: a page read alone is
// up to 401 fragments. Turning each line into a React state update re-rendered
// the whole Studio once per fragment, and while the Macro editor held 300 step
// rows every render delayed the next input report: page reads took about 6 s
// instead of under 1 s and macro step frames went out about 89 ms apart instead
// of 60 ms (claude-studio-macro300b-20261124t143047z). The buffer takes lines
// synchronously and cheaply and hands them to `flush` at most once per
// `intervalMs` from a timer, never from `push`, so the HID send/receive loop
// never waits for the UI.
export type TraceBuffer = {
  push(line: string): void;
  // Drops the pending lines without flushing them.
  clear(): void;
};

export function createTraceBuffer(
  flush: (lines: readonly string[]) => void,
  { intervalMs = 250, limit = 120 }: { intervalMs?: number; limit?: number } = {},
): TraceBuffer {
  let pending: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    timer = undefined;
    const lines = pending.length > limit ? pending.slice(-limit) : pending;
    pending = [];
    if (lines.length) flush(lines);
  };
  return {
    push(line) {
      pending.push(line);
      // Only the last `limit` lines are ever shown.
      if (pending.length > limit * 2) pending = pending.slice(-limit);
      if (timer === undefined) timer = setTimeout(run, intervalMs);
    },
    clear() {
      pending = [];
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
