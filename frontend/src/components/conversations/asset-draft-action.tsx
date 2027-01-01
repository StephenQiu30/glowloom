"use client";

import { Typeset } from "@/components/ui/typeset";
import { useRef, useState } from "react";
import { adoptAgentAssetDraft, previewAgentAssetDraft } from "@/api/agent";
import {
  assetLabels,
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
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";

type CandidateProps = {
  owner?: string;
  params: API.previewAgentAssetDraftParams;
  canvasID: string;
  kind: AssetKind;
  title: string;
  fromBook?: boolean;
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
      const list = p.entry_id
        ? []
        : (await projectDefinitions(params.pid, kind)).filter(
            ({ head: h }) =>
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
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>核对{assetLabels[kind]}设定</DialogTitle>
          <DialogDescription>
            {item?.entry_id
              ? item.digest === item.adopted_digest
                ? props.fromBook
                  ? "该版本已入库。回到全剧拆解可核对分集引用。"
                  : "该版本已确认。"
                : "已采用早前版本。此后对卡片的修改未写入设定。"
              : props.fromBook
                ? "这是候选说明，请先对照本集原文。确认后写入资产库，分集引用可在全剧拆解中补充。"
                : "确认后写入项目设定，其余候选保持不变。"}
          </DialogDescription>
        </DialogHeader>
        {item && (
          <div className="min-w-0 space-y-2 wrap-anywhere">
            <Typeset as="strong">{item.name}</Typeset>
            <Typeset variant="muted" className="whitespace-pre-wrap">
              {item.description}
            </Typeset>
          </div>
        )}
        {item && !item.entry_id && choices.length > 0 && (
          <div className="space-y-2">
            <NativeSelect
              aria-label="采用方式"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              disabled={busy}
            >
              <NativeSelectOption value="" disabled>
                选择采用方式
              </NativeSelectOption>
              <NativeSelectOption value="new">新建设定</NativeSelectOption>
              {choices.map((c) => (
                <NativeSelectOption key={c.head!.id} value={c.head!.id}>
                  合并至「{c.name}」
                </NativeSelectOption>
              ))}
            </NativeSelect>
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
        <DialogFooter>
          {error && (
            <Button onClick={() => void refresh()} disabled={busy}>
              重新核对
            </Button>
          )}
          {item && !item.entry_id && (
            <Button disabled={busy || !value} onClick={() => void confirm()}>
              {target ? "合并并确认" : "新建并确认"}
            </Button>
          )}
          {item?.entry_id && (
            <Button variant="outline" onClick={() => setOpen(false)}>
              完成
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
