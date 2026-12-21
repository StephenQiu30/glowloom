// A tab may remember one locator. Neither the session identifier nor any
// permissions, balance or content belong in browser storage.
const key = "glowloom.team-space.v1";
const scopeID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
let current: { login: string; id: string } | undefined;
let generation = 0;

async function loginTag(login: string) {
  try {
    const bytes = new TextEncoder().encode(key + ":" + login);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  } catch {
    // In-page selection still works if secure browser APIs are unavailable.
    return "";
  }
}

function read(tag: string) {
  try {
    const saved = sessionStorage.getItem(key);
    if (!tag || !saved?.startsWith(tag + ".")) return;
    const id = saved.slice(tag.length + 1);
    return scopeID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function write(value?: string) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // Private browsing or storage policies may prevent tab persistence.
  }
}

export function clearSpacePreference() {
  generation++;
  current = undefined;
  write();
}

// Always resolve the candidate against listMySpaces before switching. Save
// synchronously only after the caller has checked its request is still current.
export async function spacePreference(login: string) {
  const version = generation;
  const tag = await loginTag(login);
  return {
    id: current?.login === login ? current.id : read(tag),
    remember(space: Pick<API.SpaceView, "kind" | "id">) {
      if (version !== generation) return;
      current = { login, id: space.id };
      write(
        tag && space.kind === "team" && scopeID.test(space.id)
          ? tag + "." + space.id
          : undefined,
      );
    },
  };
}
