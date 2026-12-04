export const creditOrderStates = {
  pending: "待发放",
  issued: "已入账",
  rejected: "已拒绝",
  withdrawn: "已撤回",
} satisfies Record<API.CreditGrantOrder["state"], string>;
