const pages: Record<string, string> = {
  diagnostics: "/admin/health",
  audit: "/admin/audit",
  logs: "/admin/logs",
  creation: "/analytics",
  business: "/admin/analytics",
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
      const next = new URL(location.href);
      const path = new URL(url, location.origin).pathname;
      next.searchParams.set(
        "page",
        path === "/admin/audit"
          ? "audit"
          : path === "/analytics" || path === "/admin/analytics"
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
