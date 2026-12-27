import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";

export function ContextRing({ events }: { events?: API.CommittedEvent[] }) {
  const data = events?.findLast(
    (event) => event.event_type === "context.usage",
  )?.payload;
  if (!data) return null;
  const used: unknown = data?.input_tokens ?? data?.estimated_input_tokens,
    limit: unknown = data?.available_input_tokens;
  if (
    typeof used !== "number" ||
    typeof limit !== "number" ||
    !Number.isSafeInteger(used) ||
    !Number.isSafeInteger(limit) ||
    used < 0 ||
    limit <= 0
  )
    return null;
  const ratio = Math.min(1, used / limit);
  const prefix = data?.input_tokens === undefined ? "预计" : "上次请求";
  const label = prefix + "上下文占用 " + Math.round(100 * ratio) + "%";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          data-context-usage=""
          size="icon"
          variant="ghost"
          aria-label={label}
          title={label}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className="size-4 -rotate-90"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="10" cy="10" r="8" opacity=".18" />
            <circle
              cx="10"
              cy="10"
              r="8"
              pathLength="100"
              strokeDasharray={String(100 * ratio) + " 100"}
            />
          </svg>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 text-sm">
        <PopoverTitle>{label}</PopoverTitle>
        <p>
          {prefix}输入 {used.toLocaleString()} / {limit.toLocaleString()} Token
        </p>
        {Number.isSafeInteger(data?.cache_read_tokens) &&
          data?.cache_read_tokens >= 0 &&
          data.cache_read_tokens <= used && (
            <p>
              缓存复用 {Number(data.cache_read_tokens).toLocaleString()} Token
            </p>
          )}
        {(ratio >= 0.8 || data?.compaction_recommended === true) && (
          <p className="text-muted-foreground">上下文较长，建议开启新对话。</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
