import { RequestError } from "@/lib/request";

export const walletMetrics = {
  available: { key: "general_credits", label: "可用积分" },
  restricted: { key: "restricted_credits", label: "限模型积分" },
  held: { key: "held_credits", label: "预占积分" },
  spent: { key: "redeemed_today", label: "今日消耗" },
} as const;

export function walletStatus(
  wallet: API.WalletView | undefined,
  loading: boolean,
  error: unknown,
) {
  if (loading) return "正在读取积分";
  if (error instanceof RequestError && error.status === 403)
    return "当前账号无权查看积分";
  if (error || !wallet) return "积分暂不可读取";
  if (!wallet.enabled) return "积分服务暂未开放";
  return "积分余额暂不可读取";
}

export function formatCredits(credits?: string) {
  if (credits == null || credits === "") return "—";
  const [whole, fraction] = credits.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

// Creation controls use the initiating member's allowance even when the
// account holder may also inspect the shared team balance.
export function spendableCredits(wallet: API.WalletView) {
  return wallet.member?.available ?? wallet.general_credits;
}
export function memberLimit(member: API.WalletMember) {
  return member.ceiling == null ? "不限额" : formatCredits(member.ceiling);
}
export function payerLabel(payer?: string) {
  if (payer === "team") return "团队付款账户";
  if (payer === "personal") return "个人付款账户";
  return "当前空间付款账户";
}

const movementLabels: Record<string, string> = {
  grant: "入账",
  issue: "入账",
  freeze: "冻结",
  hold: "冻结",
  settle: "实扣",
  correction: "扣费更正",
  redeem: "实扣",
  release: "解除预占",
  expire: "到期",
  restore: "到期返还",
  compensate: "消费返还",
};

const purposes: Record<string, string> = {
  promotional: "赠送积分",
  paid: "购买积分",
  subscription: "会员积分",
  expiry_return: "返还积分",
  "image.generate": "图片生成",
  "video.generate": "视频生成",
  "audio.generate": "音频生成",
  "subject.voice": "主体配音",
  transcription: "语音转写",
  chat: "模型对话",
  creation: "工作台创作",
  workbench: "工作台创作",
  canvas: "画布创作",
  sdk: "API 调用",
  agent: "创作助手",
};

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function movementType(kind?: string) {
  switch (kind) {
    case "hold":
    case "freeze":
      return "reserved";
    case "release":
      return "released";
    case "redeem":
    case "settle":
    case "expire":
      return "debit";
    case "grant":
    case "issue":
    case "restore":
    case "compensate":
    case "correction":
      return "credit";
    default:
      return "other";
  }
}

function movementAmount(kind: string, credits?: string) {
  if (!credits || !/^[+-]?\d+(\.\d+)?$/.test(credits)) return "—";
  const unsigned = credits.replace(/^[+-]/, "");
  if (/^0+(\.0+)?$/.test(unsigned)) return "0";
  const value = formatCredits(unsigned);
  switch (movementType(kind)) {
    case "reserved":
      return "冻结 " + value;
    case "released":
      return "释放 " + value;
    case "debit":
      return "−" + value;
    case "credit":
      return "+" + value;
    default:
      return credits;
  }
}

export function presentMovement(entry: API.WalletEntry) {
  const kind = entry.kind ?? "";
  const purpose =
    purposes[entry.capability ?? ""] ?? purposes[entry.source ?? ""];
  const model = entry.model_key?.trim();
  const displayModel =
    model &&
    !/(?:candidate-|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/i.test(model)
      ? model
      : undefined;
  const date = entry.created_at ? new Date(entry.created_at) : undefined;
  const amount = movementAmount(kind, entry.credits);
  return {
    label:
      (kind === "grant" || kind === "issue") && entry.source === "paid"
        ? "充值入账"
        : (movementLabels[kind] ?? "积分变动"),
    variant:
      kind === "freeze" || kind === "hold" || kind === "release"
        ? ("outline" as const)
        : ("secondary" as const),
    purpose:
      [purpose, displayModel].filter(Boolean).join(" · ") ||
      (kind === "grant" ? "积分发放" : "账户变动"),
    amount: amount === "—" ? amount : amount + " 积分",
    time:
      date && Number.isFinite(date.getTime())
        ? dateFormat.format(date).replaceAll("/", "-")
        : undefined,
  };
}
