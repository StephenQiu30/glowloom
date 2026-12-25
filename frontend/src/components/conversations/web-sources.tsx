function source(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("url" in value) ||
    typeof value.url !== "string" ||
    !("citation" in value) ||
    typeof value.citation !== "string" ||
    !/^W[0-9a-f]{8}$/.test(value.citation)
  )
    return [];
  try {
    const url = new URL(value.url);
    if (url.protocol !== "https:" || url.username || url.password) return [];
    return [
      {
        id: value.citation,
        url: url.href,
        host: url.hostname,
        title:
          "title" in value && typeof value.title === "string"
            ? value.title.trim()
            : "",
      },
    ];
  } catch {
    return [];
  }
}
export function WebSources({ events }: { events?: API.CommittedEvent[] }) {
  const raw: unknown = events?.findLast(
    (event) => event.event_type === "web.sources",
  )?.payload.sources;
  const sources = Array.isArray(raw) ? raw.slice(0, 5).flatMap(source) : [];
  if (!sources.length) return null;
  return (
    <details className="min-w-0 text-xs text-muted-foreground">
      <summary className="cursor-pointer">网页来源 · {sources.length}</summary>
      <ul className="mt-2 space-y-2">
        {sources.map((item) => (
          <li key={item.id}>
            <a
              href={item.url}
              rel="noopener noreferrer"
              target="_blank"
              className="block truncate hover:underline focus-visible:underline"
            >
              [{item.id}] {item.title || item.host}
            </a>
            <span>{item.host}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
