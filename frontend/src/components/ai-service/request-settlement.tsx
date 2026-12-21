export function RequestCredits({ request }: { request: API.RequestLogRecord }) {
  const { credits, charged_credits: charged } = request;
  return (
    <>
      <div>实扣 {charged ?? "—"} 积分</div>
      {credits && (
        <>
          <div>预占 {credits.reserved ?? "—"} 积分</div>
          <div>最多扣 {credits.authorized ?? "—"} 积分</div>
          {!!credits.held && <div>仍冻结 {credits.held} 积分</div>}
          {!!credits.extra_charged && (
            <div>补扣 {credits.extra_charged} 积分</div>
          )}
          {!!credits.released && <div>已退回 {credits.released} 积分</div>}
          {!!credits.overage && (
            <div className="col-span-2 text-muted-foreground">
              超出授权 {credits.overage} 积分，未扣款
            </div>
          )}
        </>
      )}
    </>
  );
}

// Display the disjoint billing units returned by Go. Never derive the
// supplier's usage or the user's debit from the requested media parameters.
function mediaUsage(metrics: Record<string, unknown>) {
  let outputs = 0,
    layers = 0,
    references = 0;
  const parts: string[] = [];
  for (const [key, quantity] of Object.entries(metrics)) {
    if (
      typeof quantity !== "number" ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0
    )
      continue;
    const [kind, source, tier] = key.split(".");
    if (kind === "video" && tier) {
      parts.push(
        [
          source === "reference" ? "含参考视频" : null,
          tier,
          quantity + " Token",
        ]
          .filter(Boolean)
          .join(" · "),
      );
    } else if (kind === "image") {
      if (source === "reference") references += quantity;
      if (source === "output") outputs += quantity;
      if (source === "layer") layers += quantity;
    }
  }
  if (outputs) parts.push(`生成 ${outputs} 张`);
  if (layers) parts.push(`拆层 ${layers} 张`);
  if (references) parts.push(`计费参考图 ${references} 张`);
  return parts.join(" · ");
}

export function AttemptUsage({
  attempt,
  capability,
}: {
  attempt: API.AttemptRecord;
  capability?: API.GatewayCapability;
}) {
  const { usage } = attempt;
  if (!usage) return null;
  let text: string;
  if (usage.source === "not_charged") text = "已确认未计费";
  else if (usage.source === "missing") text = "用量待核对";
  else if (usage.metrics || capability === "video" || capability === "image")
    text = mediaUsage(usage.metrics ?? {});
  else
    text = `Token：输入 ${usage.input_tokens ?? "—"} / 输出 ${usage.output_tokens ?? "—"} / 合计 ${usage.total_tokens ?? "—"}`;
  if (!text) return null;
  return <div className="text-muted-foreground">{text}</div>;
}
