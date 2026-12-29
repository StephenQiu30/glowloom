function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

export function contextPercent(used: number, limit: number) {
  const percent = (used / limit) * 100;
  if (used > 0 && percent < 0.01) return "不足 0.01%";
  if (used < limit && percent >= 99.995) return "超过 99.99%";
  if (used > limit && percent < 100.005) return "超过 100%";
  return Number(percent.toFixed(2)) + "%";
}

function reading(data: Record<string, unknown>) {
  const actual =
    data.source === "provider_usage" || data.source === undefined
      ? count(data.input_tokens)
      : undefined;
  const estimated = actual === undefined;
  const used = actual ?? count(data.estimated_input_tokens);
  if (used === undefined) return;
  const limit = count(data.available_input_tokens) || undefined;
  const cache = estimated ? undefined : count(data.cache_read_tokens);
  return {
    estimated,
    final: data.phase === "answer",
    used,
    limit,
    percent: limit ? contextPercent(used, limit) : undefined,
    ratio: limit ? Math.min(used / limit, 1) : undefined,
    cache: cache !== undefined && cache <= used ? cache : undefined,
    output: estimated ? undefined : count(data.output_tokens),
    history: count(data.history_turns),
    episodeVerified: data.episode_verified === true,
    trimmed: data.history_trimmed === true,
    summaries: count(data.summary_count),
    recommend:
      data.compaction_recommended === true ||
      (!!limit && used >= Math.max(1, Math.floor(limit * 0.78))),
  };
}

// The same snapshot may contain assembly, answer and replay events. A new
// assembly owns its own estimate. Late measurements cannot change that owner.
export function readContextUsage(
  events: readonly API.CommittedEvent[],
  runId?: string,
) {
  let selected: ReturnType<typeof reading>;
  let current: string | undefined;
  const seen = new Set<string>();
  for (const event of events) {
    if (event.event_type !== "context.usage") continue;
    const data: Record<string, unknown> = event.payload;
    if (!data || (runId && data.root_run_id && data.root_run_id !== runId))
      continue;
    const next = reading(data);
    if (!next) continue;
    const id =
      typeof data.context_id === "string" && data.context_id
        ? data.context_id
        : undefined;
    if (id !== current) {
      if (!id || seen.has(id) || (current && data.phase !== "assembled"))
        continue;
      seen.add(id);
      current = id;
      selected = undefined;
    }
    if (
      current &&
      selected &&
      ((!selected.estimated && next.estimated) ||
        (selected.final && !next.final))
    )
      continue;
    selected = next;
  }
  return selected;
}
