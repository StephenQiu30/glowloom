import {
  createAgentSession,
  getAgentRun,
  getAgentSubmission,
  listAgentSessions,
} from "@/api/agent";
import { isProjectID } from "@/components/projects/project";
import { isApprovalOutcomeUnknown } from "@/components/conversations/conversation-state";
import { isTransientReadError, liveReadRetry } from "@/lib/read-error";
import { RequestError } from "@/lib/request";
import type { BookInput } from "./book-assets";

// A status GET on an accepted run can outlive a service restart. Never
// replay the submission, adoption, indexing or link command.
export function readAcceptedRun(
  params: { pid: string; sid: string; rid: string },
  signal: AbortSignal,
) {
  return readBookReceipt(
    signal,
    () => getAgentRun(params, { signal }),
    liveReadRetry.errorRetryCount,
  );
}
export async function readBookReceipt<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
  retries = 1,
) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const result = await read();
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (attempt >= retries || !isTransientReadError(error)) throw error;
      await new Promise<void>((resolve) => {
        function finish() {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          resolve();
        }
        const timer = setTimeout(finish, liveReadRetry.errorRetryInterval);
        signal.addEventListener("abort", finish, { once: true });
      });
    }
  }
}

export function retryableBookRun(state: API.AgentState) {
  return state.status === "failed" && !isApprovalOutcomeUnknown(state);
}

type Identity = Pick<BookInput, "pid" | "owner" | "version" | "signal">;
export function bookScope(
  { owner, pid, version }: Omit<Identity, "signal">,
  eid: string,
) {
  return ["book-assets", owner, pid, version, eid].join("/");
}

// A tab reload resumes the same accepted submission. A new paid request is
// possible only after a known failure and another explicit user decision.
export async function requestKey(key: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
  );
  bytes[6] = (bytes[6]! & 15) | 128;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes.slice(0, 16), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export async function bookRequestKeys(
  input: Omit<Identity, "signal">,
  ids: string[],
) {
  return new Map(
    await Promise.all(
      ids.map(
        async (eid) => [await requestKey(bookScope(input, eid)), eid] as const,
      ),
    ),
  );
}
function bookSessionTitle(no: number) {
  return "全剧资产 · 第" + no + "集";
}

// Only group generated conversations. Renaming or pinning a conversation
// keeps it in the main menu, even when it started as a batch task.
export function isBookSession(
  row: Pick<API.ProjectSession, "request_id" | "title" | "pinned">,
  keys: ReadonlyMap<string, string>,
  episodes: API.Episode[],
) {
  const id = row.request_id && keys.get(row.request_id);
  const no = id && episodes.find((e) => e.id === id)?.seq_no;
  return !!no && !row.pinned && row.title === bookSessionTitle(no);
}

// Session titles are editable. Resolve this actor's exact project, version and
// episode key from read-only server state, including sessions on other canvases.
export async function bookSessions(input: Identity, ids: string[]) {
  const { pid, signal } = input;
  const keys = await bookRequestKeys(input, ids);
  const sessions = new Map<string, API.ProjectSession>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await readBookReceipt(signal, () =>
      listAgentSessions(
        { pid, limit: 50, ...(cursor ? { cursor } : {}) },
        { signal },
      ),
    );
    for (const row of page.items) {
      const eid = row.request_id && keys.get(row.request_id);
      if (!eid) continue;
      if (
        row.project_id !== pid ||
        !isProjectID(row.id) ||
        !isProjectID(row.canvas_id) ||
        sessions.has(eid)
      )
        throw new RequestError("invalid_receipt");
      sessions.set(eid, row);
    }
    cursor = page.next_cursor;
    if (cursor) {
      if (cursors.has(cursor)) throw new RequestError("invalid_receipt");
      cursors.add(cursor);
    }
  } while (cursor && sessions.size < keys.size);
  return sessions;
}

// Reuse only the current project's verified episode key, regardless of
// the mutable title. Session creation is a write and is never auto-retried.
export async function resolveBookSession(
  input: Identity,
  part: { eid: string; no: number },
  canvas: string,
  existing?: API.ProjectSession,
) {
  const { pid, signal } = input;
  if (!isProjectID(canvas)) throw new RequestError("invalid_receipt");
  const key = await requestKey(bookScope(input, part.eid));
  signal.throwIfAborted();
  if (existing && existing.request_id !== key)
    throw new RequestError("invalid_receipt");
  const session =
    existing ??
    (await createAgentSession(
      { pid },
      {
        request_id: key,
        title: bookSessionTitle(part.no),
        canvas_id: canvas,
      },
      { signal },
    ));
  if (
    !isProjectID(session.id) ||
    session.project_id !== pid ||
    !isProjectID(session.canvas_id) ||
    session.canvas_id !== canvas
  )
    throw new RequestError("invalid_receipt");
  return {
    id: session.id,
    canvas_id: session.canvas_id,
    execution_revision: session.execution_revision,
  };
}

// Follow existing successors even on a fresh page. Only an absent receipt
// after an acknowledged failure can offer a new retry key to the caller.
export async function existingBookRun(
  input: Identity,
  eid: string,
  sid: string,
): Promise<{ snapshot?: API.RunSnapshot; nextRequest?: string }> {
  const { pid, signal } = input;
  const scope = bookScope(input, eid);
  let previous: API.RunSnapshot | undefined;
  const seen = new Set<string>();
  for (;;) {
    signal.throwIfAborted();
    const requestId = await requestKey(
      scope + "/run/" + (previous?.root_run_id ?? ""),
    );
    let accepted: API.AcceptedRun;
    try {
      accepted = await readBookReceipt(signal, () =>
        getAgentSubmission({ pid, sid, requestId }, { signal }),
      );
    } catch (error) {
      if (error instanceof RequestError && error.status === 404)
        return { snapshot: previous, nextRequest: requestId };
      throw error;
    }
    const rid = accepted.root_run_id;
    if (accepted.session_id !== sid || !isProjectID(rid) || seen.has(rid))
      throw new RequestError("invalid_receipt");
    seen.add(rid);
    const snapshot = await readAcceptedRun({ pid, sid, rid }, signal);
    if (
      snapshot.session_id !== sid ||
      snapshot.root_run_id !== rid ||
      snapshot.submission_id !== accepted.submission_id
    )
      throw new RequestError("invalid_receipt");
    if (!retryableBookRun(snapshot.state)) return { snapshot };
    previous = snapshot;
  }
}
