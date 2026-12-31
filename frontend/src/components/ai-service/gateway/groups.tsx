"use client";
import { Typeset } from "@/components/ui/typeset";
import { Overview, bars } from "./overview";
import { Layers, ChartColumn, Network } from "lucide-react";
import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { ChevronDown, ChevronRight } from "lucide-react";
import { GroupEditor, membersOf, strategies } from "./group-editor";
import { listRoutingGroups, listGatewayServices } from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModelName, strategy } from "./presentation";

export function RoutingGroups({ actorID }: { actorID: string }) {
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<boolean>();
  const { data, error, mutate } = useSWR(
    ["gateway-services", actorID, getSessionGeneration()],
    () => listGatewayServices(),
    { refreshInterval: 10000 },
  );
  const aliases = useSWR(
    ["routing-groups", actorID, getSessionGeneration()],
    () => listRoutingGroups(),
    { refreshInterval: 10000 },
  );
  const [editor, edit] = useState<API.RoutingGroup>();
  const services = (data ?? []).filter(
    (s) => s.capability === "chat" && s.primary_member_id && s.model_id,
  );
  const term = search.trim().toLowerCase();
  const visible = (aliases.data ?? []).filter((g) =>
    [
      g.name,
      g.code,
      g.pattern,
      ...membersOf(g, services).map((m) => m.code),
    ].some((x) => x?.toLowerCase().includes(term)),
  );
  const matches = services.filter((s) =>
    [s.code, s.name].some((value) => value?.toLowerCase().includes(term)),
  );
  const groups = matches.filter((s) => s.configured);
  const defaults = matches.filter((s) => !s.configured);
  const open = !!term || (expanded ?? groups.length === 0);
  const enabled = visible.filter((g) => g.enabled);
  const valid = matches.filter(
    (s) => s.enabled && (s.eligible_members ?? 0) > 0,
  );
  const automatic = visible.filter((g) => g.pattern).length;
  function rows(items: typeof matches) {
    return (
      <ul className="divide-y rounded-xl border bg-card">
        {items.map((s) => (
          <li
            key={s.model_id}
            className="flex flex-wrap items-center gap-3 p-4"
          >
            <Link
              className="min-w-0 basis-full hover:underline sm:flex-1"
              href={"/admin/ai-gateway/groups?service=" + s.model_id}
            >
              <ModelName
                code={s.code}
                caption={s.name !== s.code ? s.name : null}
              />
            </Link>
            <Typeset as="span" variant="muted">
              {s.configured ? strategy(s.strategy) : "默认单路"} · 最多{" "}
              {s.max_attempts ?? 1} 次
            </Typeset>
            <Typeset as="span" variant="body" className="tabular-nums sm:w-32">
              {!s.enabled ? (
                "服务已停用"
              ) : s.eligible_members === 0 ? (
                <Typeset as="span" className="text-destructive">
                  无有效成员
                </Typeset>
              ) : (
                "有效成员 " +
                (s.eligible_members ?? "—") +
                " / " +
                (s.members ?? "—")
              )}
            </Typeset>
            <div className="flex items-center gap-2 max-sm:basis-full">
              <Button variant="outline" size="sm" asChild>
                <Link
                  href={
                    "/admin/ai-gateway/services?panel=policies&service=" +
                    s.model_id
                  }
                >
                  {s.configured ? "编辑策略" : "配置策略"}
                </Link>
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <Link href={"/admin/ai-gateway/groups?service=" + s.model_id}>
                  成员
                  <ChevronRight />
                </Link>
              </Button>
            </div>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="admin-page @container">
      {aliases.data &&
        data &&
        !error &&
        !aliases.error &&
        (visible.length > 0 || matches.length > 0) && (
          <Overview
            label="路由组概览"
            panels={[
              [
                Layers,
                "路由组",
                visible.length,
                bars(
                  [
                    ["手动", visible.length - automatic, "bg-chart-2"],
                    ["自动", automatic, "bg-chart-1"],
                  ],
                  visible.length,
                ),
              ],
              [
                Network,
                "启用组",
                enabled.length,
                bars(
                  [
                    [
                      "资源优先",
                      enabled.filter((g) => g.strategy === "capacity").length,
                      "bg-chart-2",
                    ],
                    [
                      "加权分配",
                      enabled.filter((g) => g.strategy === "weighted").length,
                      "bg-chart-1",
                    ],
                    [
                      "顺序",
                      enabled.filter((g) => g.strategy === "priority").length,
                      "bg-chart-4",
                    ],
                  ],
                  enabled.length,
                ),
              ],
              [
                ChartColumn,
                "有效模型 / 匹配",
                valid.length + " / " + matches.length,
                bars(
                  [
                    ["已配策略", groups.length, "bg-chart-2"],
                    ["默认单路", defaults.length, "bg-chart-4"],
                  ],
                  matches.length,
                ),
              ],
            ]}
          />
        )}
      <div className="flex items-center gap-3">
        <Input
          type="search"
          className="max-w-sm min-w-0"
          aria-label="搜索路由组和模型"
          placeholder="搜索路由组和模型"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button className="ml-auto" onClick={() => edit({})}>
          新建路由组
        </Button>
      </div>
      {editor && (
        <GroupEditor
          initial={editor}
          services={services}
          close={() => edit(undefined)}
          saved={() => {
            edit(undefined);
            void aliases.mutate();
          }}
        />
      )}
      {aliases.error && (
        <Button variant="outline" onClick={() => void aliases.mutate()}>
          路由组读取失败，重试
        </Button>
      )}
      {visible.length > 0 && (
        <ul className="divide-y rounded-xl border bg-card">
          {visible.map((g) => {
            const list = membersOf(g, services);
            const count = list.filter(
              (s) => s.enabled && (s.eligible_members ?? 0) > 0,
            ).length;
            return (
              <li
                key={g.code}
                className="flex flex-wrap items-center gap-4 p-4"
              >
                <div className="min-w-0 basis-full sm:flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Typeset as="strong" className="wrap-anywhere">
                      {g.name}
                    </Typeset>
                    <Typeset
                      as="code"
                      variant="caption"
                      className="wrap-anywhere"
                    >
                      {g.code}
                    </Typeset>
                    {g.pattern && (
                      <Typeset as="span" className="text-xs">
                        自动 · {g.pattern}
                      </Typeset>
                    )}
                  </div>
                  <Typeset variant="muted" className="mt-1 wrap-anywhere">
                    {list
                      .slice(0, 4)
                      .map((m) => m.code)
                      .join(" · ") || "暂无匹配模型"}
                    {list.length > 4 ? " …" : ""}
                  </Typeset>
                </div>
                <Typeset as="span" variant="body">
                  {strategies[g.strategy as keyof typeof strategies]}
                </Typeset>
                <Typeset as="span" variant="body" className="sm:w-32">
                  {!g.enabled ? (
                    "已停用"
                  ) : !data || error ? (
                    "状态未知"
                  ) : count ? (
                    "有效模型 " + count + " / " + list.length
                  ) : (
                    <Typeset as="span" className="text-destructive">
                      无有效模型
                    </Typeset>
                  )}
                </Typeset>
                <Button variant="outline" size="sm" onClick={() => edit(g)}>
                  编辑路由组
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {matches.length > 0 && (
        <Typeset as="h2" className="font-medium">
          模型线路
        </Typeset>
      )}
      {error ? (
        <Button variant="outline" onClick={() => void mutate()}>
          路由组加载失败，重试
        </Button>
      ) : !data ? (
        <Typeset>正在读取路由组…</Typeset>
      ) : null}
      {data && !error && !matches.length && !visible.length && (
        <Typeset>
          {term ? "没有匹配的路由组或模型" : "暂无已绑定线路的对话模型"}
        </Typeset>
      )}
      {groups.length > 0 && rows(groups)}
      {defaults.length > 0 && (
        <>
          <Button
            variant="ghost"
            aria-expanded={open}
            disabled={!!term}
            onClick={() => setExpanded(!open)}
          >
            {open ? <ChevronDown /> : <ChevronRight />}默认单路 ·{" "}
            {defaults.length}
          </Button>
          {open && rows(defaults)}
        </>
      )}
    </div>
  );
}
