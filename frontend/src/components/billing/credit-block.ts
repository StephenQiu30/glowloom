const creditBlocks = new Map([
  ["credits_insufficient", "可用积分不足。"],
  ["member_spending_paused", "团队已暂停你的积分消费，请联系管理员。"],
  ["member_limit_exceeded", "本次消费将超过你的团队积分上限。"],
  ["budget_insufficient", "项目预算不足，请调整数量或联系管理员。"],
]);

export function creditBlockMessage(code: unknown) {
  return typeof code === "string" ? creditBlocks.get(code) : undefined;
}

const settlementBlocks = new Map([
  ["credits_insufficient", "积分不足，到账后将自动扣费并交付。"],
  [
    "member_spending_paused",
    "消费已暂停。请联系管理员恢复消费，系统将自动重试扣费。",
  ],
  [
    "member_limit_exceeded",
    "剩余额度不足以补扣差额。请联系管理员调整上限，无需重新生成。",
  ],
  ["budget_insufficient", "预算不足以补扣差额。请联系管理员，无需重新生成。"],
]);

export function settlementBlockMessage(code?: string) {
  return code ? settlementBlocks.get(code) : undefined;
}
