export const numberValue = (value: number | null) =>
  value === null ? "未接入" : new Intl.NumberFormat("zh-CN").format(value);
export const rateValue = (value: number | null) =>
  value === null
    ? "不适用"
    : new Intl.NumberFormat("zh-CN", {
        style: "percent",
        maximumFractionDigits: 2,
      }).format(value);
export const timestamp = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(new Date(value))
    : "未接入";
export const originName: Record<string, string> = {
  canvas: "画布",
  agent: "Agent",
  pipeline: "流水线",
  batch: "批量",
  system: "系统",
};
export const outputKindName: Record<string, string> = {
  image: "图片",
  video: "视频",
  text: "文本",
  audio: "音频",
};
export const statusName: Record<string, string> = {
  succeeded: "成功",
  completed: "完成",
  failed: "失败",
  cancelled: "已取消",
  partial: "部分完成",
  unknown: "待核对",
  reconciling: "核对中",
  manual: "待人工核对",
  draft: "草稿",
  quoted: "已报价",
  confirmed: "已确认",
  submitting: "提交中",
  submitted: "已提交",
  ingesting: "登记中",
  cancelling: "取消中",
  expired: "已过期",
  accepted: "已接受",
  running: "执行中",
  queued: "排队中",
  success: "成功",
  denied: "拒绝",
  info: "信息",
  warn: "警告",
  error: "错误",
};
