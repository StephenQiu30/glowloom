import { getCreditWallet } from "@/api/billing";
import { PAGE_SIZE_OPTIONS } from "@/lib/pagination";
import {
  movementType,
  payerLabel,
  presentMovement,
  walletMetrics,
} from "./wallet-presentation";

export async function collectWallet(
  signal: AbortSignal,
  progress: (count: number) => void,
) {
  const entries: API.WalletEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let first: API.WalletView | undefined;
  do {
    signal.throwIfAborted();
    const page = await getCreditWallet(
      { limit: Math.max(...PAGE_SIZE_OPTIONS), cursor },
      { signal },
    );
    signal.throwIfAborted();
    first ??= page;
    if (
      !page.enabled ||
      !page.history_available ||
      page.payer !== first.payer ||
      page.version !== first.version
    )
      throw new Error("账户发生变化");
    entries.push(...(page.entries ?? []));
    progress(entries.length);
    cursor = page.next_cursor;
    if (cursor) {
      if (seen.has(cursor) || !page.entries?.length)
        throw new Error("流水分页异常");
      seen.add(cursor);
    }
  } while (cursor);
  return { ...first, entries };
}

function header(...names: string[]) {
  return names.map((value) => ({
    value,
    fontWeight: "bold" as const,
    backgroundColor: "#273452",
    color: "#FFFFFF",
  }));
}
function credits(value?: string) {
  if (!value) return null;
  return /^[-+]?\d+(\.\d+)?$/.test(value) &&
    value.replace(/\D/g, "").length <= 15
    ? Number(value)
    : value;
}
export function walletSheets(wallet: API.WalletView) {
  const entries = wallet.entries ?? [];
  return [
    {
      sheet: "积分总览",
      columns: [{ width: 22 }, { width: 32 }],
      data: [
        header("项目", "数值"),
        ["付款账户", payerLabel(wallet.payer)],
        ...Object.values(walletMetrics).map(({ label, key }) => [
          label,
          credits(wallet[key]),
        ]),
        ["流水笔数", entries.length],
      ],
    },
    {
      sheet: "积分流水",
      stickyRowsCount: 1,
      autoFilter: entries.length
        ? {
            from: { row: 1, column: 1 },
            to: { row: entries.length + 1, column: 9 },
          }
        : false,
      columns: [23, 16, 48, 17, 17, 17, 40, 40, 40].map((width) => ({ width })),
      data: [
        header(
          "时间（北京时间）",
          "类型",
          "项目",
          "积分变动",
          "冻结积分",
          "释放积分",
          "流水号",
          "操作号",
          "发放单号",
        ),
        ...entries.map((entry) => {
          const m = presentMovement(entry);
          const type = movementType(entry.kind);
          const reserved = type === "reserved";
          const released = type === "released";
          const unsigned = entry.credits?.replace(/^[+-]/, "");
          const value = credits(unsigned);
          const delta =
            type === "other"
              ? credits(entry.credits)
              : type === "debit" && unsigned
                ? credits("-" + unsigned)
                : value;
          return [
            m.time ?? null,
            m.label,
            m.purpose,
            reserved || released ? null : delta,
            reserved ? value : null,
            released ? value : null,
            entry.id ?? null,
            entry.operation_id ?? null,
            entry.grant_order_id ?? null,
          ];
        }),
      ],
    },
  ];
}
