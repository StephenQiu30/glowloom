"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import useSWR from "swr";
import { bindCharacterImage } from "@/api/agent";
import { getBibleEntry } from "@/api/bible";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { isProjectID } from "@/components/projects/project";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RequestError } from "@/lib/request";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useScriptWrite } from "./use-script-write";

export type SheetIntent = {
  label: string;
  target: API.TurnaroundTarget | API.TurnaroundTarget[];
};
export function CharacterTurnaround({
  owner,
  projectID,
  entry,
  images,
  initialLook,
  close,
  generate,
  refresh,
}: {
  owner: string;
  projectID: string;
  entry: API.Summary;
  images: API.AssetSummary[];
  initialLook?: string;
  close: () => void;
  generate: (prompt: string, sheet: SheetIntent) => void;
  refresh: () => Promise<unknown>;
}) {
  const id = entry.head!.id!;
  const { data, error, isLoading } = useSWR(
    [owner, projectID, "turnaround", id, entry.head?.current_version_id],
    () => getBibleEntry({ pid: projectID, kind: "character", id }),
  );
  const [selected, setSelected] = useState(initialLook);
  const [assetID, setAssetID] = useState("");
  const request = useScriptWrite();
  const head = data?.head;
  const role = data?.current?.character;
  const available = role?.looks?.filter((l) => isProjectID(l.id)) ?? [];
  const look =
    available.find((l) => l.id === selected) ??
    (!selected && available.length === 1 ? available[0] : undefined);
  const valid =
    head?.project_id === projectID &&
    head.id === id &&
    !head.deleted &&
    !head.redirect_id &&
    isProjectID(head.current_version_id) &&
    head.current_version_id === head.confirmed_version_id &&
    head.current_version_id === data?.current?.id &&
    head.current_version_id === entry.head?.current_version_id &&
    head.revision === entry.head?.revision &&
    Number.isSafeInteger(head.revision);
  const target: API.TurnaroundTarget = {
    entry_id: id,
    version_id: head?.current_version_id,
    expected_revision: head?.revision,
    look_id: look?.id,
  };
  const items = images.filter(
    (i) =>
      i.kind === "image" &&
      i.project_id === projectID &&
      isProjectID(i.id) &&
      Number.isSafeInteger(i.revision) &&
      (i.revision ?? 0) > 0,
  );
  const image = items.find((i) => i.id === assetID);
  const requiresLook = !!role?.looks?.length || !!selected;
  const ready = valid && !!role && (!!look || !requiresLook) && !request.locked;
  async function bind() {
    if (!ready || !image) return;
    const { entry_id, ...pin } = target;
    await request.submit(async ({ signal }) => {
      const result = await bindCharacterImage(
        { pid: projectID, cid: entry_id! },
        { ...pin, asset_id: image.id, asset_revision: image.revision },
        { signal },
      );
      if (
        result.status !== "adopted" ||
        !isProjectID(result.confirmed_version_id) ||
        result.target?.entry_id !== id ||
        result.target.version_id !== pin.version_id ||
        result.target.look_id !== pin.look_id ||
        result.image?.asset_id !== image.id ||
        result.image?.asset_revision !== image.revision
      )
        throw new RequestError("invalid_receipt");
      if (!signal.aborted) {
        void refresh();
        close();
      }
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !request.pending) close();
      }}
    >
      <DialogContent className="max-h-[85dvh] min-w-0 overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {entry.name}的三视图
          </DialogTitle>
          <DialogDescription>
            用一张正面、侧面、背面整图作为主图和三视图。生成时请在「模型与偏好」选择图片模型，确认报价后才会提交。
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <Typeset role="status">正在读取造型…</Typeset>
        ) : error || !valid ? (
          <Typeset role="alert">
            角色设定已变化或不可用，请返回资产库重新核对。
          </Typeset>
        ) : (
          <>
            {available.length > 1 ? (
              <NativeSelect
                aria-label="目标造型"
                disabled={request.locked}
                value={look?.id ?? ""}
                onChange={(e) => setSelected(e.target.value)}
              >
                <NativeSelectOption value="" disabled>
                  选择造型
                </NativeSelectOption>
                {available.map((l) => (
                  <NativeSelectOption value={l.id} key={l.id}>
                    {l.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : (
              <Typeset variant="body">
                {look?.name ??
                  (requiresLook ? "请先为角色确认造型" : "默认造型")}
              </Typeset>
            )}
            {items.length > 0 && (
              <NativeSelect
                aria-label="已有三视图"
                value={image?.id ?? ""}
                disabled={request.locked}
                onChange={(e) => setAssetID(e.target.value)}
              >
                <NativeSelectOption value="">选择项目图片</NativeSelectOption>
                {items.map((i) => (
                  <NativeSelectOption value={i.id} key={i.id}>
                    {i.file_name || "项目图片"}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
            {image?.id && (
              <div className="relative h-44 overflow-hidden rounded-lg bg-muted">
                <ProjectMediaPreview
                  projectID={projectID}
                  kind="image"
                  id={image.id}
                  fit="contain"
                />
              </div>
            )}
          </>
        )}
        {request.error && <FeedbackToast message={request.error} />}
        <DialogFooter>
          {request.unknown ? (
            <Button onClick={() => void request.submit()}>重试原操作</Button>
          ) : (
            <>
              <Button
                disabled={!ready}
                variant={image ? "outline" : "default"}
                onClick={() => {
                  if (!ready) return;
                  const label = [role?.name, look?.name]
                    .filter(Boolean)
                    .join(" · ");
                  close();
                  generate(
                    "为「" +
                      label +
                      "」生成一张正面、侧面、背面并排的角色三视图。",
                    { label, target },
                  );
                }}
              >
                准备生成
              </Button>
              {image && (
                <Button disabled={!ready} onClick={() => void bind()}>
                  采用并确认
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type RoleOption = {
  entry: API.Summary;
  looks: API.LookContent[];
  current: boolean;
};

export function BatchTurnaround({
  choices,
  projectID,
  episodeID,
  generate,
  disabled,
}: {
  choices: RoleOption[];
  projectID: string;
  episodeID?: string;
  generate: (prompt: string, intent: SheetIntent) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<API.TurnaroundTarget[]>([]);
  const rows = choices.flatMap(({ entry, looks, current }) => {
    const h = entry.head;
    if (
      h?.kind !== "character" ||
      h.project_id !== projectID ||
      !isProjectID(h.id) ||
      h.deleted ||
      h.redirect_id
    )
      return [];
    const available = looks.filter(
      (l) =>
        isProjectID(l.id) &&
        !l.references?.some((r) => r.media?.asset_id) &&
        (!episodeID ||
          !l.applies_to?.length ||
          l.applies_to.some((a) => a.episode_id === episodeID)),
    );
    if (looks.length && !available.length) return [];
    const pin: API.TurnaroundTarget = {
      entry_id: h.id,
      expected_revision: h.revision,
      version_id: h.current_version_id,
    };
    const valid =
      current &&
      isProjectID(h.current_version_id) &&
      h.current_version_id === h.confirmed_version_id &&
      Number.isSafeInteger(h.revision) &&
      (h.revision ?? 0) > 0;
    const index = selected.findIndex((p) => p.entry_id === h.id);
    const item = selected[index];
    const look = available.find((l) => l.id === item?.look_id);
    const stale =
      !!item &&
      (!valid ||
        item.version_id !== pin.version_id ||
        item.expected_revision !== pin.expected_revision ||
        (item.look_id != null && !look));
    return [
      {
        id: h.id,
        name: entry.name ?? "未命名角色",
        pin,
        available,
        valid,
        index,
        item,
        look,
        stale,
      },
    ];
  });
  const ordered = selected.map((p) =>
    rows.find((row) => row.id === p.entry_id),
  );
  const stale = ordered.some((r) => !r || r.stale);
  const ready =
    !disabled &&
    selected.length > 0 &&
    selected.length <= 20 &&
    !stale &&
    ordered.every((r) => r && (!r.available.length || r.look));
  function prepare() {
    if (!ready) return;
    const label = ordered
      .map((r) => [r!.name, r!.look?.name].filter(Boolean).join(" · "))
      .join("、");
    generate(
      "按所选顺序为「" +
        label +
        "」各生成一张正面、侧面、背面并排的角色三视图。",
      { label, target: selected.length === 1 ? selected[0]! : selected },
    );
    setOpen(false);
  }
  return (
    <>
      <Button
        disabled={disabled}
        onClick={() => {
          setSelected([]);
          setOpen(true);
        }}
      >
        批量生成
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] min-w-0 overflow-y-auto">
          <DialogHeader>
            <DialogTitle>选择三视图角色</DialogTitle>
            <DialogDescription>
              每人选一个缺图造型，最多 20 人。发送后逐项核价，确认后才会生成。
            </DialogDescription>
          </DialogHeader>
          {rows.length === 0 && (
            <Typeset role="status">当前筛选下没有缺图的角色。</Typeset>
          )}
          {rows.map(
            ({ id, name, valid, index, pin, available, item, look }) => (
              <div className="grid gap-2" key={id}>
                <Label className="flex min-w-0 items-center gap-3 text-sm">
                  <Checkbox
                    aria-label={name}
                    disabled={index < 0 && (!valid || selected.length >= 20)}
                    checked={index >= 0}
                    onCheckedChange={(on) =>
                      setSelected((list) =>
                        on
                          ? [
                              ...list,
                              {
                                ...pin,
                                ...(available.length === 1
                                  ? { look_id: available[0]!.id }
                                  : {}),
                              },
                            ]
                          : list.filter((t) => t.entry_id !== id),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {index >= 0 && index + 1 + " · "}
                    {name}
                  </span>
                  <Typeset as="span" className="text-muted-foreground">
                    {!valid
                      ? "请先确认当前设定"
                      : available.length === 0
                        ? "默认造型"
                        : available.length === 1
                          ? available[0]?.name
                          : null}
                  </Typeset>
                </Label>
                {item && available.length > 1 && (
                  <NativeSelect
                    aria-label={name + "的造型"}
                    value={look?.id ?? ""}
                    onChange={(e) => {
                      const value = e.target.value;
                      setSelected((list) =>
                        list.map((p) =>
                          p.entry_id === id ? { ...p, look_id: value } : p,
                        ),
                      );
                    }}
                  >
                    <NativeSelectOption disabled value="">
                      选择造型
                    </NativeSelectOption>
                    {available.map((l) => (
                      <NativeSelectOption key={l.id} value={l.id}>
                        {l.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                )}
              </div>
            ),
          )}
          {stale && (
            <div role="alert" className="text-sm">
              角色设定已更新，请重新选择。
              <Button variant="ghost" onClick={() => setSelected([])}>
                清空选择
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button disabled={!ready} onClick={prepare}>
              准备生成（{selected.length}）
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
