/** The log center retains seven days. Keep lookups inside its accepted window. */
export function logHref(
  id?: string,
  occurredAt?: string,
  serverTime?: string,
  environment?: string,
) {
  if (!id || !occurredAt || !serverTime) return null;
  const at = Date.parse(occurredAt);
  const now = Date.parse(serverTime);
  const min = now - 7 * 86400000 + 1000;
  if (!Number.isFinite(at) || !Number.isFinite(now) || at < min || at > now)
    return null;
  const q = new URLSearchParams({
    lookup: id,
    ...(environment ? { environment } : {}),
    from: new Date(Math.max(min, at - 600000)).toISOString(),
    to: new Date(Math.min(now, at + 3600000)).toISOString(),
  });
  return "/admin/logs?" + q;
}
