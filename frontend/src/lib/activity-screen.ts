// Keep telemetry opt-in. New navigation entries must not become labels by default.
const activitySections = new Set([
  "explore",
  "canvas-home",
  "canvas",
  "assets",
  "ai-tools",
  "motion-studio",
  "marketing-studio",
  "short-drama",
  "conversations",
  "teams",
  "account",
  "billing",
  "analytics",
  "notifications",
  "works",
  "admin",
]);

/** Never include a slug, UUID, search term or referrer in a telemetry label. */
export function activityScreen(pathname: string) {
  if (pathname === "/") return "home";
  if (pathname.startsWith("/p/")) return "project";
  const [prefix, section] = pathname.split("/", 2);
  return prefix === "" && activitySections.has(section) ? section : "other";
}
