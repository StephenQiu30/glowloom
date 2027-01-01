"use client";

import { Typeset } from "@/components/ui/typeset";
import { useRef, useState, type ReactNode } from "react";
import { adoptAgentAssetDraft, previewAgentAssetDraft } from "@/api/agent";
import {
  assetLabels,
  assetNameKey,
  projectDefinitions,
  type AssetKind,
} from "@/components/projects/project-definitions";
import { useRefreshDefinitions } from "@/components/projects/use-refresh-definitions";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ChevronsUpDown } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandInput,
  CommandEmpty,
  CommandList,
  CommandItem,
} from "@/components/ui/command";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";

type CandidateProps = {
  owner?: string;
  params: API.previewAgentAssetDraftParams;
  canvasID: string;
  kind: AssetKind;
  title: string;
  fromBook?: boolean;
  review?: { digest: string; source: ReactNode };
  onAdopted?: () => void;
};

const hash = /^[0-9a-f]{64}$/;

function checkResult(
  { params, canvasID, kind }: CandidateProps,
  p: API.AssetDraft,
) {
  if (
    p.canvas_id !== canvasID ||
    p.node_id !== params.node ||
    p.kind !== kind ||
    !p.name?.trim() ||
    !p.description?.trim() ||
    !hash.test(p.digest ?? "")
  )
    throw new Error("候选设定已变化，请重新核对。");
  if (
    (p.entry_id || p.version_id || p.adopted_digest) &&
    (!isProjectID(p.entry_id) ||
      !isProjectID(p.version_id) ||
      !hash.test(p.adopted_digest ?? ""))
  )
    throw new Error("采用记录不完整，请重新核对。");
}

function AdoptionPicker({
  kind,
  choices,
  value,
  onChange,
  disabled,
}: {
  kind: AssetKind;
  choices: API.Summary[];
  value: string;
  onChange: (next: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = assetNameKey(query);
  const name = choices.find((c) => c.head?.id === value)?.name;
  const label = name
    ? `合并至「${name}」`
    : value === "new"
      ? "新建设定"
      : "选择采用方式";
  const placeholder = `搜索已有${assetLabels[kind]}`;
  function close(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }
  function select(next: string) {
    onChange(next);
    close(false);
  }
  return (
    <Popover open={open} onOpenChange={close}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-9 w-full min-w-0 justify-between text-left whitespace-normal"
          aria-label={value ? `采用方式，${label}` : "采用方式"}
          disabled={disabled}
        >
          <span className="min-w-0 wrap-anywhere">{label}</span>
          <ChevronsUpDown data-icon="inline-end" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="选择采用方式"
        className="max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) p-0"
      >
        <Command shouldFilter={false}>
          <CommandInput
            aria-label={placeholder}
            placeholder={placeholder}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList className="min-h-0 overscroll-contain">
            <CommandEmpty>没有匹配的设定</CommandEmpty>
            {!needle && (
              <CommandItem value="new" onSelect={select}>
                新建设定
              </CommandItem>
            )}
            {choices
              .filter((c) => assetNameKey(c.name ?? "").includes(needle))
              .map((c) => (
                <CommandItem
                  key={c.head!.id}
                  value={c.head!.id}
                  onSelect={select}
                >
                  <span className="min-w-0 wrap-anywhere">
                    合并至「{c.name}」
                  </span>
                </CommandItem>
              ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function AssetDraftAction(props: CandidateProps) {
  const { params, kind, title } = props;
  const refreshDefinitions = useRefreshDefinitions(props.owner, params.pid);
  const [open, setOpen] = useState(false);
  const [item, setItem] = useState<API.AssetDraft>();
  const [choices, setChoices] = useState<API.Summary[]>([]);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ticket = useRef(0);
  const sending = useRef(false);
  const target = choices.find((c) => c.head?.id === value)?.head;
  const changed = !!(
    props.review &&
    item &&
    props.review.digest !== item.digest
  );
  async function refresh() {
    const current = ++ticket.current;
    setItem(undefined);
    setChoices([]);
    setValue("");
    setError("");
    setBusy(true);
    try {
      const p = await previewAgentAssetDraft(params);
      if (ticket.current !== current) return;
      checkResult(props, p);
      if (props.review && p.digest !== props.review.digest) {
        setItem(p);
        return;
      }
      const list = p.entry_id
        ? []
        : (await projectDefinitions(params.pid, kind)).filter(
            ({ head: h, name }) =>
              name?.trim() &&
              h?.project_id === params.pid &&
              h.kind === kind &&
              isProjectID(h.id) &&
              !h.deleted &&
              !h.redirect_id &&
              isProjectID(h.current_version_id) &&
              h.current_version_id === h.confirmed_version_id &&
              Number.isSafeInteger(h.revision) &&
              (h.revision ?? 0) > 0,
          );
      if (ticket.current !== current) return;
      if (p.entry_id && error) {
        refreshDefinitions();
        props.onAdopted?.();
      }
      setItem(p);
      setChoices(list);
      if (!list.length) setValue("new");
    } catch (cause) {
      if (ticket.current === current) setError(readErrorMessage(cause));
    } finally {
      if (ticket.current === current) setBusy(false);
    }
  }
  async function confirm() {
    if (
      !item?.digest ||
      changed ||
      item.entry_id ||
      busy ||
      sending.current ||
      (!target && value !== "new")
    )
      return;
    sending.current = true;
    setBusy(true);
    try {
      const done = await adoptAgentAssetDraft(params, {
        digest: item.digest,
        expected_revision: target?.revision ?? 0,
        ...(target ? { target_id: target.id } : {}),
      });
      checkResult(props, done);
      if (
        !done.entry_id ||
        done.digest !== item.digest ||
        done.adopted_digest !== item.digest ||
        (target && done.entry_id !== target.id)
      )
        throw new Error("回执与本次选择不一致，请重新核对。");
      setItem(done);
      refreshDefinitions();
      props.onAdopted?.();
    } catch (cause) {
      setError(readErrorMessage(cause));
      setItem(undefined);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (sending.current) return;
        setOpen(next);
        if (next) void refresh();
        else ticket.current++;
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`核对「${title}」设定`}>
          核对设定
        </Button>
      </DialogTrigger>
      <DialogContent
        className={
          props.review
            ? "flex flex-col gap-3 sm:max-w-[min(46rem,calc(100%-2rem))]"
            : "max-h-[85dvh] overflow-y-auto"
        }
      >
        <DialogHeader className="shrink-0 pr-6">
          <DialogTitle>核对{assetLabels[kind]}设定</DialogTitle>
          <DialogDescription>
            {changed
              ? "候选设定已变化。请返回全剧拆解，核对已有任务后再打开。"
              : item?.entry_id
                ? item.digest === item.adopted_digest
                  ? props.fromBook
                    ? "该版本已入库。回到全剧拆解可核对分集引用。"
                    : "该版本已确认。"
                  : "已采用早前版本。此后对卡片的修改未写入设定。"
                : props.fromBook
                  ? "对照原文确认后写入资产库。可在全剧拆解中补充分集引用。"
                  : "确认后写入项目设定，其余候选保持不变。"}
          </DialogDescription>
        </DialogHeader>
        {item && !changed && (
          <div
            role={props.review ? "region" : undefined}
            aria-label={props.review ? "候选说明与原文" : undefined}
            tabIndex={props.review ? 0 : undefined}
            className={
              props.review
                ? "min-h-14 min-w-0 space-y-2 overflow-y-auto overscroll-contain wrap-anywhere focus-visible:outline-ring"
                : "min-w-0 space-y-2 wrap-anywhere"
            }
          >
            <Typeset as="strong">{item.name}</Typeset>
            <div
              className={
                props.review ? "grid min-w-0 gap-4 sm:grid-cols-2" : undefined
              }
            >
              <div className="min-w-0">
                {props.fromBook && (
                  <Typeset variant="caption">候选说明</Typeset>
                )}
                <Typeset variant="muted" className="whitespace-pre-wrap">
                  {item.description}
                </Typeset>
              </div>
              {props.review && (
                <div className="min-w-0">{props.review.source}</div>
              )}
            </div>
          </div>
        )}
        {item && !changed && !item.entry_id && choices.length > 0 && (
          <div className="min-w-0 shrink-0 space-y-2">
            <AdoptionPicker
              kind={kind}
              choices={choices}
              value={value}
              onChange={setValue}
              disabled={busy}
            />
            {target && (
              <Typeset variant="muted">
                保留已有名称和内容，追加这段描述，名称不同时将新名称加入别名。
              </Typeset>
            )}
          </div>
        )}
        {error && (
          <FeedbackToast message={error} onDismiss={() => setError("")} />
        )}
        {busy && !item && (
          <Typeset as="span" role="status">
            正在读取设定…
          </Typeset>
        )}
        <DialogFooter className="shrink-0">
          {error && (
            <Button onClick={() => void refresh()} disabled={busy}>
              重新核对
            </Button>
          )}
          {item && !changed && !item.entry_id && (
            <Button disabled={busy || !value} onClick={() => void confirm()}>
              {!value ? "确认采用" : target ? "合并并确认" : "新建并确认"}
            </Button>
          )}
          {(item?.entry_id || changed) && (
            <Button variant="outline" onClick={() => setOpen(false)}>
              {changed ? "返回" : "完成"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
