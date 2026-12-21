export const microsPerCredit = 100_000;

export function formatCreditMicros(amount: number) {
  return `${(amount / microsPerCredit).toLocaleString("zh-CN", { maximumFractionDigits: 5 })} 积分`;
}
