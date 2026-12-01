import { LogCenter } from "./log-center";
export const metadata = { title: "日志服务中心 · 织光" };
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
  return <LogCenter initial={query} />;
}
