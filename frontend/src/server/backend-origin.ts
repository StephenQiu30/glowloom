type BackendEnvironment = Readonly<Record<string, string | undefined>>;

export function getBackendOrigin(
  environment: BackendEnvironment = process.env,
): string {
  return requireOrigin(
    environment.GLOWLOOM_BACKEND_ORIGIN,
    "GLOWLOOM_BACKEND_ORIGIN",
  );
}

export function getCanvasLiveOrigin(
  environment: BackendEnvironment = process.env,
): string {
  const value = environment.GLOWLOOM_CANVAS_LIVE_ORIGIN;
  return value === undefined
    ? getBackendOrigin(environment)
    : requireOrigin(value, "GLOWLOOM_CANVAS_LIVE_ORIGIN");
}

function requireOrigin(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new Error(`${name} is required`);
  }

  let origin: URL;
  try {
    origin = new URL(value.trim());
  } catch {
    throw new Error(`${name} must be an HTTP(S) origin`);
  }

  if (
    (origin.protocol !== "http:" && origin.protocol !== "https:") ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(`${name} must be an HTTP(S) origin`);
  }

  return origin.origin;
}
