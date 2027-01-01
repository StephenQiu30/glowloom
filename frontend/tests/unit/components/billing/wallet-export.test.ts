/** @jest-environment node */
import { expect, it, jest } from "@jest/globals";
import { unzipSync, strFromU8 } from "fflate";
import write from "write-excel-file/node";

const load = jest.fn<typeof import("@/api/billing").getCreditWallet>();
jest.doMock("@/api/billing", () => ({ getCreditWallet: load }));
const { collectWallet, walletSheets } =
  require("@/components/billing/wallet-export") as typeof import("@/components/billing/wallet-export");
const page = {
  enabled: true,
  history_available: true,
  version: 3,
  entries: [{ kind: "freeze", credits: "2" }],
  next_cursor: "next",
};
it("从首页读取全部流水并将实扣、冻结和释放分列写入 Excel", async () => {
  load.mockResolvedValueOnce(page).mockResolvedValueOnce({
    ...page,
    next_cursor: undefined,
    entries: [
      { kind: "settle", credits: "1.5", model_key: "=1+1" },
      { kind: "release", credits: "0.5" },
    ],
  });
  const wallet = await collectWallet(new AbortController().signal, () => {});
  expect(wallet.entries).toHaveLength(3);
  expect(load).toHaveBeenLastCalledWith(
    expect.objectContaining({ cursor: "next" }),
    expect.anything(),
  );
  const file = await write(walletSheets(wallet)).toBuffer();
  const xml = unzipSync(new Uint8Array(file));
  const ledger = strFromU8(xml["xl/worksheets/sheet2.xml"]);
  expect(ledger).toContain('autoFilter ref="A1:I4"');
  expect(ledger).not.toContain("<f>");
  for (const [cell, value] of [
    ["E2", "2"],
    ["D3", "-1.5"],
    ["F4", "0.5"],
  ]) {
    expect(ledger).toMatch(
      new RegExp('r="' + cell + '"[^>]*><v>' + value + "</v>"),
    );
  }
});
it.each([
  { history_available: false },
  { version: 4 },
  { next_cursor: "next" },
])("拒绝异常分页 %o", async (change) => {
  load
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, ...change });
  await expect(
    collectWallet(new AbortController().signal, () => {}),
  ).rejects.toThrow();
});
it("取消后停止读取后续分页", async () => {
  const controller = new AbortController();
  load.mockResolvedValueOnce(page);
  await expect(
    collectWallet(controller.signal, () => controller.abort()),
  ).rejects.toThrow();
});
