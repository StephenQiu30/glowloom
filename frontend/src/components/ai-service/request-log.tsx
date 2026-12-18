"use client";

import { useState } from "react";
import useSWR from "swr";
import { listAiGatewayRequests } from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ContentState } from "@/components/layout/content-state";
import { AiServiceTable } from "./admin-table";
import { uuidPattern } from "./admin-fields";

const states: Record<string, string> = {
  sending: "派发中",
  pending: "处理中",
  unknown: "待核对",
  received: "已收回执",
  settled: "已结算",
  released: "已释放",
};

export function GatewayRequests({ actorID }: { actorID: string }) {
  const [id, setID] = useState("");
  const { data, error, isLoading, mutate } = useSWR(
    ["gateway-requests", actorID, getSessionGeneration(), id],
    () => listAiGatewayRequests(id ? { id } : {}),
    { shouldRetryOnError: false },
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const next = String(
            new FormData(event.currentTarget).get("id") ?? "",
          ).trim();
          if (next === id) void mutate();
          else setID(next);
        }}
      >
        <Input
          className="max-w-sm"
          name="id"
          aria-label="请求编号"
          placeholder="输入请求编号，留空查看最近 100 条"
          pattern={uuidPattern}
        />
        <Button type="submit" disabled={isLoading}>
          查询
        </Button>
      </form>
      {error ? (
        <ContentState
          state="error"
          title="请求记录读取失败"
          actions={<Button onClick={() => void mutate()}>重试</Button>}
        />
      ) : isLoading ? (
        <ContentState
          state="loading"
          title="正在读取请求记录"
          loadingLayout="table"
        />
      ) : (
        <AiServiceTable
          label="请求记录"
          columns={[
            "时间",
            "请求编号",
            "模型",
            "来源",
            "渠道",
            "尝试",
            "状态",
            "实扣积分",
          ]}
          empty="暂无请求记录"
          rows={(data ?? []).map((row) => ({
            id: row.id,
            label: row.id,
            cells: [
              new Date(row.created_at).toLocaleString("zh-CN"),
              row.id,
              row.model,
              row.origin,
              row.suppliers || "—",
              row.attempts,
              states[row.state] ?? row.state,
              row.charged ?? "—",
            ],
          }))}
        />
      )}
    </div>
  );
}
