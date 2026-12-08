import {
  resumeCanvasInvitationFlow,
  startCanvasInvitationFlow,
} from "@/api/identity";

// The UUID locates a path-scoped HttpOnly cookie. It cannot resume the flow on its own.
const flowStorageKey = "glowloom.canvas-invitation.flow";
const flowIDPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let token = "";
let savedToken = "";

export function pendingInvitation() {
  return token;
}

function flowStorage(value?: string) {
  try {
    if (value === undefined) {
      const id = sessionStorage.getItem(flowStorageKey) ?? "";
      return flowIDPattern.test(id) ? id : "";
    }
    if (flowIDPattern.test(value))
      sessionStorage.setItem(flowStorageKey, value);
    else sessionStorage.removeItem(flowStorageKey);
  } catch {
    // Same-app navigation still works in browsers that block sessionStorage.
  }
  return "";
}

export function clearInvitation() {
  token = "";
  savedToken = "";
  flowStorage("");
}

export function readInvitationFragment() {
  if (typeof window === "undefined" || !window.location.hash) return token;
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const values = fragment.getAll("token");
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  clearInvitation();
  token =
    values.length === 1 && /^[A-Za-z0-9_-]{20,512}$/.test(values[0])
      ? values[0]
      : "";
  return token;
}

export async function rememberCanvasInvitation(
  proof: string,
  signal: AbortSignal,
) {
  if (!proof || savedToken === proof || signal.aborted) return;
  const flow = await startCanvasInvitationFlow({ token: proof }, { signal });
  if (flowIDPattern.test(flow.id ?? "") && token === proof && !signal.aborted) {
    flowStorage(flow.id);
    savedToken = proof;
  }
}

export async function restorePendingInvitation(signal: AbortSignal) {
  if (token) return token;
  const flow = flowStorage();
  if (!flow) return "";
  try {
    const result = await resumeCanvasInvitationFlow({ flow }, { signal });
    if (!signal.aborted && flowStorage() === flow && !token) {
      token = result.token ?? "";
      savedToken = token;
    }
  } catch {
    // The original link can resume a flow whose browser session has expired.
  }
  return token;
}

export function hasCanvasInvitationFlow() {
  return !!flowStorage();
}
