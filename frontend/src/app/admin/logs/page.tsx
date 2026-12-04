import { LogCenter, type LogCenterTab } from "./log-center";
export const metadata = { title: "日志与诊断 · 织光" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const query: Record<string, string> = {};
  for (const key of [
    "environment",
    "lookup",
    "group",
    "from",
    "to",
    "service",
    "outcome",
    "min_ms",
    "q",
  ])
    if (typeof raw[key] === "string") query[key] = raw[key];
  const rawTab = typeof raw.tab === "string" ? raw.tab : undefined;
  const initialTab: LogCenterTab | undefined =
    rawTab === "issues" ||
    rawTab === "events" ||
    rawTab === "sources" ||
    rawTab === "diagnostics" ||
    rawTab === "audit"
      ? rawTab
      : undefined;
  return <LogCenter initial={query} initialTab={initialTab} />;
}
