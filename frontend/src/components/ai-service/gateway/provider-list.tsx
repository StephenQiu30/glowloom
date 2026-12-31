"use client";
import { Typeset } from "@/components/ui/typeset";
import { IconAction } from "@/components/ui/icon-action";

import { Overview, bars } from "./overview";
import { Layers, ChartColumn, Network } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ChevronDown,
  Ellipsis,
  Eye,
  EyeOff,
  KeyRound,
  Settings2,
  Trash2,
} from "lucide-react";
import { fetchAiGatewayChannelModels } from "@/api/aiGateway";
import { stamp, duration } from "./presentation";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

type Props = {
  compact: boolean;
  channels: API.Channel[];
  presets: API.ProviderPreset[];
  searching: boolean;
  edit: (channel: API.Channel) => void;
  keys: (channel: API.Channel) => void;
  remove: (channel: API.Channel) => void;
  toggle: (channel: API.Channel, enabled: boolean) => Promise<void>;
};
export function providerHost(url?: string) {
  try {
    return new URL(url ?? "").host || "地址未配置";
  } catch {
    return "地址未配置";
  }
}
function CatalogProbe({
  channel,
  name,
  compact,
}: {
  compact: boolean;
  channel: string;
  name?: string;
}) {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{
    label: string;
    at: string;
    elapsed: number;
    failed: boolean;
  }>();
  const [auto, setAuto] = useState(false);
  const probe = useCallback(async () => {
    if (pending) return;
    setPending(true);
    const start = performance.now();
    let label = "目录探测失败",
      failed = true;
    try {
      const r = await fetchAiGatewayChannelModels(
        { channel_id: channel },
        { timeout: 30000 },
      );
      failed = false;
      if (r.source === "auth_only") setAuto(false);
      label =
        r.verified && r.source === "live"
          ? "目录可读"
          : r.source === "auth_only"
            ? "不支持目录"
            : "目录未验证";
    } catch {
      /* Never render an upstream error body or credentials. */
    } finally {
      setResult({
        label,
        failed,
        at: new Date().toISOString(),
        elapsed: performance.now() - start,
      });
      setPending(false);
    }
  }, [pending, channel]);
  useEffect(() => {
    if (!auto || pending) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void probe();
    }, 300000);
    return () => window.clearInterval(timer);
  }, [auto, pending, probe]);
  return (
    <div className="contents sm:flex sm:items-center sm:gap-1">
      <span
        role="status"
        className={
          "order-last basis-full pl-9 text-xs empty:hidden sm:order-none sm:basis-auto sm:pl-0 sm:text-right " +
          (result?.failed ? "text-destructive" : "text-muted-foreground")
        }
      >
        {pending
          ? "探测中…"
          : result && (
              <>
                {result.label}
                <span className="ml-2 sm:ml-0 sm:block">
                  {stamp(result.at)} · {duration(result.elapsed)}
                </span>
              </>
            )}
        {result && result.label !== "不支持目录" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={"自动探活 " + (name ?? channel)}
            aria-pressed={auto}
            className="ml-1 h-6 px-1 text-xs"
            onClick={() => setAuto(!auto)}
          >
            {auto ? "停止自动探活" : "每 5 分钟探活"}
          </Button>
        )}
      </span>
      <IconAction
        compact={compact}
        text="探活"
        label={"探测供应商目录 " + (name ?? channel)}
        title="读取供应商目录，不发起生成"
        icon={Activity}
        onClick={probe}
        disabled={pending}
      />
    </div>
  );
}
function ProviderRow({
  channel: ch,
  category,
  masked,
  compact,
  edit,
  keys,
  remove,
  toggle,
}: Pick<Props, "compact" | "edit" | "keys" | "remove" | "toggle"> & {
  channel: API.Channel;
  category?: string;
  masked: boolean;
}) {
  const [pending, setPending] = useState(false);
  const credentials = ch.credentials?.filter((c) => c.state === "active");
  const type =
    category === "aggregator"
      ? "中转"
      : category === "vendor"
        ? "厂商"
        : category === "custom"
          ? "自定义"
          : null;
  const suffix = credentials?.find((c) => c.key_last4)?.key_last4?.slice(-4);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-1 px-2 py-2 sm:gap-4 sm:px-4">
      <Button
        variant="ghost"
        className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-1 text-left sm:gap-3"
        aria-label={"配置 " + ch.name}
        onClick={() => edit(ch)}
      >
        <ProviderLogo
          adapterKey={ch.preset_id}
          logoAssetID={ch.logo_asset_id}
          logoUrl={ch.logo_url}
          iconOnly
          className="size-6 shrink-0"
        />
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <Typeset as="span" className="truncate">
              {ch.name}
            </Typeset>
            {type && (
              <Badge className="hidden sm:inline-flex" variant="secondary">
                {type}
              </Badge>
            )}
          </span>
          <span className="mt-0.5 flex gap-1 text-xs font-normal text-muted-foreground">
            <Typeset
              as="span"
              className="truncate"
              title={providerHost(ch.base_url)}
            >
              {providerHost(ch.base_url)}
            </Typeset>
            <Typeset as="span" className="shrink-0">
              · {ch.model_count ?? "—"} 个模型
            </Typeset>
          </span>
        </span>
      </Button>
      {ch.enabled && ch.id && (
        <CatalogProbe
          compact={compact}
          key={ch.id + (ch.updated_at ?? "")}
          channel={ch.id}
          name={ch.name}
        />
      )}
      <Button
        variant="ghost"
        aria-label={"管理 " + ch.name + " 的密钥"}
        onClick={() => keys(ch)}
        className="px-1 text-muted-foreground"
      >
        <KeyRound />
        {!masked && suffix
          ? "••••" +
            suffix +
            ((credentials?.length ?? 0) > 1
              ? " +" + (credentials!.length - 1)
              : "")
          : credentials
            ? "密钥 " + credentials.length
            : "密钥"}
      </Button>
      <Switch
        checked={!!ch.enabled}
        disabled={pending || !ch.id}
        aria-label={"切换 " + ch.name + " 启停状态"}
        onCheckedChange={async (enabled) => {
          setPending(true);
          try {
            await toggle(ch, enabled);
          } finally {
            setPending(false);
          }
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            aria-label={"更多操作 " + ch.name}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => edit(ch)}>
            <Settings2 />
            配置模型
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => keys(ch)}>
            <KeyRound />
            管理密钥
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => remove(ch)}>
            <Trash2 />
            删除供应商
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
export function ProviderList({
  channels,
  presets,
  searching,
  ...actions
}: Props) {
  const [masked, setMasked] = useState(true);
  const [open, setOpen] = useState(false);
  const enabled = channels.filter((ch) => ch.enabled),
    disabled = channels.filter((ch) => !ch.enabled);
  const list = (items: API.Channel[], name: string) => (
    <ul aria-label={name} className="divide-y rounded-xl border bg-card">
      {items.map((ch) => (
        <ProviderRow
          key={ch.id}
          channel={ch}
          category={presets.find((p) => p.id === ch.preset_id)?.category}
          masked={masked}
          {...actions}
        />
      ))}
    </ul>
  );
  const credentials = enabled.flatMap((ch) => ch.credentials ?? []);
  const active = credentials.filter((c) => c.state === "active").length;
  const vendorCount = (type: string) =>
    channels.filter(
      (ch) => presets.find((p) => p.id === ch.preset_id)?.category === type,
    ).length;
  const vendors = vendorCount("vendor"),
    relays = vendorCount("aggregator");
  const expanded = searching || enabled.length === 0;
  return (
    <div className="space-y-4">
      {channels.length > 0 && (
        <Overview
          label="供应商概览"
          panels={[
            [
              Network,
              "供应商",
              channels.length,
              bars(
                [
                  ["已启用", enabled.length, "bg-chart-2"],
                  ["已停用", disabled.length, "bg-chart-4"],
                ],
                channels.length,
              ),
            ],
            [
              Layers,
              "厂商直连",
              vendors,
              bars(
                [
                  ["中转", relays, "bg-chart-1"],
                  ["其他", channels.length - vendors - relays, "bg-chart-4"],
                ],
                channels.length,
              ),
            ],
            [
              ChartColumn,
              "启用渠道密钥",
              credentials.length,
              bars(
                [
                  ["活跃", active, "bg-chart-2"],
                  ["非活跃", credentials.length - active, "bg-chart-4"],
                ],
                credentials.length,
              ),
            ],
          ]}
        />
      )}
      <div className="flex items-center justify-between">
        <Typeset as="h2" variant="label">
          供应商列表
        </Typeset>
        <Button size="sm" variant="ghost" onClick={() => setMasked((v) => !v)}>
          {masked ? <Eye /> : <EyeOff />}
          {masked ? "显示密钥尾号" : "隐藏密钥尾号"}
        </Button>
      </div>
      {enabled.length > 0 && list(enabled, "已启用供应商")}
      {disabled.length > 0 && (
        <Collapsible
          open={expanded || open}
          onOpenChange={setOpen}
          className="space-y-2"
        >
          <CollapsibleTrigger
            disabled={expanded}
            className="group flex items-center gap-2 py-2 text-sm text-muted-foreground"
          >
            已停用 {disabled.length}
            {!expanded && (
              <ChevronDown className="size-4 group-data-[state=open]:rotate-180" />
            )}
          </CollapsibleTrigger>
          <CollapsibleContent>
            {list(disabled, "已停用供应商")}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
