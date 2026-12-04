const pages: Record<string, string> = {
  diagnostics: "/admin/health",
  audit: "/admin/audit",
  logs: "/admin/logs",
  creation: "/analytics",
  business: "/admin/analytics",
  "data-center": "/admin/analytics",
  "data-center-topics": "/admin/analytics/topics",
  "data-center-catalog": "/admin/analytics/catalog",
};
export function usePathname() {
  const params = new URLSearchParams(location.search);
  const page = params.get("page") ?? "diagnostics";
  if (page === "creation" && params.get("role") !== "creator")
    return "/admin/analytics";
  return pages[page] ?? "/admin/health";
}
export function useRouter() {
  return {
    push: (url: string) => {
      const target = new URL(url, location.origin);
      const next = new URL(location.href);
      for (const key of [
        "view",
        "topic",
        "drill",
        "page",
        "record",
        "lookup",
        "day",
        "group",
        "metric",
        "period",
      ]) {
        next.searchParams.delete(key);
      }
      for (const [k, v] of target.searchParams) {
        next.searchParams.set(k, v);
      }
      const path = target.pathname;
      next.searchParams.set(
        "page",
        path === "/admin/audit"
          ? "audit"
          : path === "/admin/logs"
            ? "logs"
            : path === "/admin/analytics/topics"
              ? "data-center-topics"
              : path === "/admin/analytics/catalog"
                ? "data-center-catalog"
                : path === "/admin/analytics"
                  ? "data-center"
                  : path === "/analytics"
                    ? "creation"
                    : "diagnostics",
      );
      location.href = next.href;
    },
    replace: () => {},
    back: () => history.back(),
    refresh: () => location.reload(),
  };
}
export function useSearchParams() {
  return new URLSearchParams(location.search);
}
