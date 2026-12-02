"use client";
import { useState } from "react";
import Link from "next/link";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { useRouter, useSearchParams } from "next/navigation";
import { Download, Link2, RefreshCw } from "lucide-react";
import {
  readDataCenter,
  openDataCenterView,
  saveDataCenterView,
  downloadDataCenterExport,
} from "@/api/dataCenter";
import { useInsightRead } from "@/components/insights/use-insight-read";
import {
  Loading,
  Panel,
  useInsightIdentity,
} from "@/components/insights/shared";
import { AdminHeading } from "@/components/governance/admin-layout";
import { PageLayout } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RequestError } from "@/lib/request";
import {
  Overview,
  Groups,
  Trend,
  Growth,
  Funnel,
  Finance,
  Performance,
  Adoption,
  Outcomes,
  Catalog,
  Receipts,
  Table,
  type Report,
  type Href,
} from "./report-tables";
import "./data-center.css";

const paths: Record<string, string> = {
  overview: "/admin/analytics",
  topics: "/admin/analytics/topics",
  catalog: "/admin/analytics/catalog",
};
const views: Record<string, string> = {
  overview: "业务总览",
  topics: "专题分析",
  catalog: "数据目录",
};
const topics: Record<string, string> = {
  growth: "增长与留存",
  creation: "创作与交付",
  models: "模型与成本",
  operations: "运营与治理",
};
const keys =
  "from to zone compare organization space_type scope project origin model modality dimension unit interval metric group day period lookup window generation page".split(
    " ",
  );
function query(data: Record<string, unknown>) {
  return new URLSearchParams(
    Object.entries(data)
      .filter(([, v]) => v != null && v !== "")
      .map(([k, v]) => [k, String(v)]),
  );
}
function issue(e: unknown) {
  if (!(e instanceof RequestError)) return "数据服务暂时不可用，请重试。";
  if (e.status === 403) return "当前账号缺少此范围的授权。";
  if (e.status === 410) return "固定快照已经过期，请重新计算。";
  if (e.status === 413) return "查询超过容量上限，请缩短日期范围或选择项目。";
  if (e.status === 422) return "筛选条件无效，请核对日期、时区和业务编号。";
  if (e.code === "publication_pending")
    return "业务数据正在建立首个快照，请稍后刷新。";
  return "读取失败，请重试。";
}
function Filters({ r, href }: { r?: Report; href: Href }) {
  const router = useRouter(),
    c = r?.criteria ?? {};
  return (
    <form
      className="dc-filter"
      onSubmit={(e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.currentTarget));
        router.push(
          href({
            ...Object.fromEntries(
              Object.entries(data).map(([k, v]) => [k, String(v) || undefined]),
            ),
            page: undefined,
            day: undefined,
            group: undefined,
            lookup: undefined,
            drill: undefined,
            ref: undefined,
          }),
        );
      }}
    >
      <div className="dc-inline">
        <Label>
          起始日期
          <Input name="from" type="date" defaultValue={c.from} />
        </Label>
        <Label>
          截止日期
          <Input name="to" type="date" defaultValue={c.to} />
        </Label>
        <Label>
          对照区间
          <NativeSelect name="compare" defaultValue={c.compare ?? "previous"}>
            <NativeSelectOption value="previous">
              上一等长区间
            </NativeSelectOption>
            <NativeSelectOption value="weekday">相同星期</NativeSelectOption>
          </NativeSelect>
        </Label>
        <Button type="submit">应用筛选</Button>
      </div>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" type="button">
            范围与分析设置
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent forceMount className="data-[state=closed]:hidden">
          <div className="dc-inline">
            {[
              ["organization", "组织编号"],
              ["scope", "空间编号"],
              ["project", "项目编号"],
              ["model", "模型版本或编号"],
              ["origin", "来源入口"],
              ["modality", "模型能力"],
            ].map(([k, l]) => (
              <Label key={k}>
                {l}
                <Input
                  name={k}
                  defaultValue={String(c[k as keyof typeof c] ?? "")}
                />
              </Label>
            ))}
            <Label>
              空间类型
              <NativeSelect name="space_type" defaultValue={c.space_type ?? ""}>
                <NativeSelectOption value="">全部空间</NativeSelectOption>
                <NativeSelectOption value="personal">个人</NativeSelectOption>
                <NativeSelectOption value="team">团队</NativeSelectOption>
              </NativeSelect>
            </Label>
            <Label>
              业务时区
              <NativeSelect
                name="zone"
                defaultValue={c.zone ?? "Asia/Shanghai"}
              >
                {[
                  "Asia/Shanghai",
                  "UTC",
                  "America/Los_Angeles",
                  "Europe/London",
                ].map((z) => (
                  <NativeSelectOption key={z}>{z}</NativeSelectOption>
                ))}
              </NativeSelect>
            </Label>
            <Label>
              分析对象
              <NativeSelect name="unit" defaultValue={c.unit ?? "actor"}>
                <NativeSelectOption value="actor">按用户</NativeSelectOption>
                <NativeSelectOption value="project">按项目</NativeSelectOption>
              </NativeSelect>
            </Label>
            <Label>
              观察窗（天）
              <Input
                type="number"
                min="1"
                max="30"
                name="window"
                defaultValue={c.window ?? 7}
              />
            </Label>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </form>
  );
}
function Operations({ r, href }: { r: Report; href: Href }) {
  return (
    <Panel title="运营与治理">
      <Table
        heads={["业务对象", "本期凭据", "定义", "明细"]}
        rows={(r.catalog ?? [])
          .filter((d) =>
            ["通知与治理", "创作与执行", "用户与组织", "项目与画布"].includes(
              d.domain ?? "",
            ),
          )
          .map((d) => [
            d.name,
            d.count,
            d.rule,
            <Link
              key="records"
              href={href({
                metric: d.kind,
                drill: 1,
                page: 0,
                group: undefined,
                day: undefined,
              })}
            >
              查看明细
            </Link>,
          ])}
      />
    </Panel>
  );
}
export function DataCenter({
  view,
}: {
  view: "overview" | "topics" | "catalog";
}) {
  const params = useSearchParams();
  const raw = params.toString();
  const identity = useInsightIdentity();
  const router = useRouter();
  const [action, setAction] = useState("");
  const [notice, setNotice] = useState("");
  const [share, setShare] = useState("");
  const requestKey = new URLSearchParams(
    Array.from(params).filter(([k]) => keys.includes(k) || k === "ref"),
  ).toString();
  const read = useInsightRead(identity + ":" + requestKey, async (signal) => {
    try {
      const current = new URLSearchParams(raw);
      const ref = current.get("ref");
      const entries = Object.fromEntries(
        Array.from(current).filter(([k]) => keys.includes(k)),
      );
      let q: API.readDataCenterParams = entries;
      if (ref) {
        const saved = await openDataCenterView({ id: ref }, { signal });
        q = {
          ...saved.criteria,
          generation: saved.generation,
          page: Number(current.get("page") ?? 0),
        };
      }
      return { report: await readDataCenter(q, { signal }), error: "" };
    } catch (e) {
      return { report: undefined, error: issue(e) };
    }
  });
  const r = read.data?.report;
  const topic = params.get("topic") ?? "growth";
  const drill = params.get("drill") === "1";
  const href: Href = (changes, next = view) => {
    const base = new URLSearchParams(raw);
    if (r) {
      base.delete("ref");
      for (const [k, v] of query({ ...r.criteria, generation: r.generation }))
        base.set(k, v);
    }
    for (const [k, v] of Object.entries(changes)) {
      if (v === undefined || v === "") base.delete(k);
      else base.set(k, String(v));
    }
    const s = base.toString();
    return (paths[next] ?? paths.overview) + (s ? "?" + s : "");
  };
  async function save(purpose: string) {
    if (!r?.criteria || !r.generation) return;
    setAction(purpose);
    setNotice("");
    setShare("");
    try {
      const ref = await saveDataCenterView({
        purpose,
        generation: r.generation,
        criteria: r.criteria,
      });
      if (!ref.id) throw Error();
      if (purpose === "export") {
        const file = await downloadDataCenterExport({ id: ref.id });
        const blob = new Blob(["\uFEFF" + (file.csv ?? "")], {
          type: "text/csv;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.filename ?? "analytics.csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice("已导出 " + (file.count ?? 0) + " 条凭据。");
      } else {
        const url = new URL(paths[view], window.location.origin);
        url.searchParams.set("ref", ref.id);
        url.searchParams.set("topic", topic);
        for (const k of ["record", "sort", "page"]) {
          const val = params.get(k);
          if (val) url.searchParams.set(k, val);
        }
        if (drill) url.searchParams.set("drill", "1");
        setShare(url.toString());
        try {
          await navigator.clipboard.writeText(url.toString());
          setNotice("视图链接已复制。");
        } catch {
          setNotice("可从下方复制视图链接。");
        }
      }
    } catch (e) {
      setNotice(issue(e));
    } finally {
      setAction("");
    }
  }
  const refresh = () => {
    const url = href({
      generation: undefined,
      ref: undefined,
      page: undefined,
    });
    if (url === window.location.pathname + window.location.search)
      read.refresh();
    else router.push(url);
  };
  return (
    <PageLayout screen="platform/analytics" hideSearch>
      <div className="dc-workspace">
        <AdminHeading title="数据管理中心">
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={read.pending}
          >
            <RefreshCw />
            刷新数据
          </Button>
        </AdminHeading>
        <nav aria-label="数据中心视图" className="dc-nav">
          {Object.entries(views).map(([k, v]) => (
            <Link
              key={k}
              aria-current={view === k ? "page" : undefined}
              href={href({ drill: undefined, page: undefined }, k)}
            >
              {v}
            </Link>
          ))}
        </nav>
        {read.pending ? (
          <Loading />
        ) : !r ? (
          <>
            <p role="alert">{read.data?.error || "未能读取数据。"}</p>
            <Filters href={href} />
            <Button variant="outline" onClick={refresh}>
              重新计算
            </Button>
          </>
        ) : (
          <>
            <div className="dc-heading">
              <div>
                <h1>{views[view]}</h1>
                <p className="dc-note">
                  数据截止{" "}
                  {new Date(r.as_of ?? "").toLocaleString("zh-CN", {
                    timeZone: r.criteria?.zone,
                  })}{" "}
                  · {r.criteria?.zone} · {r.version} / {r.generation}
                </p>
              </div>
              <div className="dc-actions">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!action}
                  onClick={() => save("fixed")}
                >
                  <Link2 />
                  分享固定快照
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!action}
                  onClick={() => save("rolling")}
                >
                  保存滚动视图
                </Button>
                {r.authority?.exportable && r.authority?.details && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!action}
                    onClick={() => save("export")}
                  >
                    <Download />
                    导出当前明细
                  </Button>
                )}
              </div>
            </div>
            {notice && <p role="status">{notice}</p>}
            {share && (
              <Input
                readOnly
                aria-label="视图链接"
                value={share}
                onFocus={(e) => e.currentTarget.select()}
              />
            )}
            {Date.parse(r.server_time ?? "") - Date.parse(r.as_of ?? "") >
              180000 &&
              !params.has("generation") &&
              !params.has("ref") && (
                <p role="status">刷新延迟，当前显示最近一次成功发布的数据。</p>
              )}
            <Filters key={JSON.stringify(r.criteria)} r={r} href={href} />
            <p className="dc-note">
              本期 {r.criteria?.from} 至 {r.criteria?.to} · 对照{" "}
              {new Date(r.prior_from ?? "").toLocaleString("zh-CN", {
                timeZone: r.criteria?.zone,
              })}{" "}
              至{" "}
              {new Date(r.prior_to ?? "").toLocaleString("zh-CN", {
                timeZone: r.criteria?.zone,
              })}
              （截止时刻不含）
            </p>
            {r.suppressed && (
              <p role="status">
                当前为受限汇总。数量按 5 向下取整，低于 5
                的范围合并显示；分组及明细需要单独授权。
              </p>
            )}
            {drill && r.authority?.details ? (
              <Receipts key={raw} r={r} href={href} />
            ) : view === "catalog" ? (
              <Catalog r={r} href={href} />
            ) : view === "overview" ? (
              <>
                <Overview r={r} href={href} />
                {!r.suppressed && (
                  <>
                    <Trend r={r} href={href} />
                    <Groups r={r} href={href} />
                  </>
                )}
              </>
            ) : !r.suppressed ? (
              <>
                <nav aria-label="分析专题" className="dc-switch">
                  {Object.entries(topics).map(([k, v]) => (
                    <Link
                      key={k}
                      aria-current={topic === k ? "true" : undefined}
                      href={href({
                        topic: k,
                        group: undefined,
                        day: undefined,
                        metric: undefined,
                        page: undefined,
                      })}
                    >
                      {v}
                    </Link>
                  ))}
                </nav>
                {topic === "growth" ? (
                  <Growth r={r} href={href} />
                ) : topic === "creation" ? (
                  <>
                    <Funnel r={r} href={href} />
                    <Adoption r={r} href={href} />
                  </>
                ) : topic === "models" ? (
                  <>
                    <Groups r={r} href={href} />
                    <Outcomes r={r} href={href} />
                    <Performance r={r} href={href} />
                    <Finance r={r} href={href} />
                  </>
                ) : (
                  <Operations r={r} href={href} />
                )}
              </>
            ) : (
              <Overview r={r} href={href} />
            )}
          </>
        )}
      </div>
    </PageLayout>
  );
}
