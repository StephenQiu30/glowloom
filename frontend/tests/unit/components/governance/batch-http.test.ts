/** @jest-environment node */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "@jest/globals";
import { httpClient, setCSRFToken } from "@/lib/request";
import { teamBatchAction } from "@/app/admin/teams/_components/team-batch-actions";
import { userBatchAction } from "@/components/governance/batch-actions";
import type { BatchAction } from "@/components/governance/use-batch-operation";
import { executeBatch } from "@/components/governance/batch-execution";

const calls: unknown[] = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const data = JSON.parse(body || "{}");
  calls.push([
    req.method,
    req.url,
    data.action,
    data.targets?.length,
    Boolean(data.password),
    req.headers["x-csrf-token"],
  ]);
  res.writeHead(204).end();
});
const previous = httpClient.defaults.baseURL;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  httpClient.defaults.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setCSRFToken("fixture-proof");
});
afterAll(async () => {
  setCSRFToken(null);
  httpClient.defaults.baseURL = previous;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
async function check<T extends { id?: string }>(
  action: BatchAction<T>,
  rows: T[],
  kind: string,
  scope: string,
) {
  calls.length = 0;
  const signal = new AbortController().signal;
  const entries = await Promise.all(
    rows.map(async (row) => {
      const prepared = await action.prepare(row, signal, false);
      expect(prepared.skip).toBeUndefined();
      return {
        id: row.id!,
        label: action.label(row),
        row,
        status: "ready" as const,
        requestId: crypto.randomUUID(),
        message: "",
      };
    }),
  );
  expect(calls).toHaveLength(0);
  await executeBatch(
    entries,
    (targets) =>
      action.execute(
        targets,
        "test reason",
        signal,
        action.password ? "fixture-only" : "",
      ),
    (e) => expect(e.status).not.toBe("failed"),
    signal,
  );
  expect(calls).toEqual([
    [
      "POST",
      "/api/platform/" + scope + "/batch",
      kind,
      rows.length,
      action.password,
      "fixture-proof",
    ],
  ]);
  if (action.recover) {
    calls.length = 0;
    await action.recover(entries, signal);
    expect(calls).toEqual([
      [
        "POST",
        "/api/platform/users/batch-receipts",
        kind,
        rows.length,
        false,
        "fixture-proof",
      ],
    ]);
  }
}
const rows = (kind: string) =>
  Array.from({ length: 20 }, () => ({
    id: crypto.randomUUID(),
    revision: "1",
    batch_actions: [kind],
  }));
it.each(["enable", "disable", "delete", "revoke_sessions"] as const)(
  "用户 %s 确认和回执分别只有一个 HTTP 请求",
  async (kind) =>
    check(
      userBatchAction(kind, "self"),
      rows(kind) as API.PlatformUserView[],
      kind,
      "users",
    ),
);
it.each(["suspend", "restore"] as const)(
  "团队 %s 确认只有一个 HTTP 请求",
  async (kind) => check(teamBatchAction(kind), rows(kind), kind, "teams"),
);
