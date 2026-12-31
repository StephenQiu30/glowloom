"use client";
import useSWR from "swr";
import { getBibleEntry } from "@/api/bible";
import { ProjectMediaPreview } from "@/components/media/project-media";
import type { AssetKind as Kind } from "@/components/projects/project-definitions";
import { Button } from "@/components/ui/button";
import { Typeset } from "@/components/ui/typeset";
import {
  Dialog,
  DialogHeader,
  DialogFooter,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

export function AssetDetail({
  entry,
  pid,
  kind,
  close,
  generate,
  owner,
  episodes,
  lookID,
  openCanvas,
  onSheet,
}: {
  entry: API.Summary;
  owner: string;
  episodes: API.Episode[];
  lookID?: string;
  openCanvas?: () => void;
  onSheet?: (lookID?: string) => void;
  pid: string;
  kind: Kind;
  close: () => void;
  generate?: (prompt: string) => void;
}) {
  const id = entry.head?.id;
  const { data, error, isLoading } = useSWR(
    id
      ? [
          owner,
          pid,
          "asset-detail",
          kind,
          id,
          entry.head?.current_version_id,
          entry.head?.revision,
        ]
      : null,
    () => getBibleEntry({ pid, kind, id: id! }),
  );
  const current =
    !error &&
    data?.head?.project_id === pid &&
    data.head.id === id &&
    data.head.kind === kind &&
    !data.head.deleted &&
    !data.head.redirect_id &&
    data.head.revision === entry.head?.revision &&
    data.current?.id === entry.head?.current_version_id
      ? data.current
      : undefined;
  const looks = current?.character?.looks?.filter(
    (l) => !lookID || l.id === lookID,
  );
  const valid = !!current && (!lookID || looks?.length === 1);
  const numbers = new Map(
    episodes.filter((e) => !e.is_delete && e.id).map((e) => [e.id, e.seq_no]),
  );
  function accept(action: () => void) {
    if (!valid) return;
    close();
    action();
  }
  const description = isLoading
    ? "正在读取设定"
    : error
      ? "读取设定失败"
      : !valid
        ? "设定已变化，请返回资产页重新核对。"
        : current?.[kind]?.description;
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent
        className="min-w-0 sm:max-w-2xl"
        {...(!description && { "aria-describedby": undefined })}
      >
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="wrap-anywhere">{entry.name}</DialogTitle>
          {description && (
            <DialogDescription className="wrap-anywhere">
              {description}
            </DialogDescription>
          )}
        </DialogHeader>
        {valid &&
          looks?.map((look) => (
            <section key={look.id} className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <Typeset as="h3" className="min-w-0 font-medium wrap-anywhere">
                  {look.name}
                </Typeset>
                {!lookID && look.id && onSheet && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={"为「" + look.name + "」准备三视图"}
                    onClick={() => accept(() => onSheet(look.id))}
                  >
                    准备三视图
                  </Button>
                )}
              </div>
              {!!look.applies_to?.length && (
                <Typeset variant="caption">
                  适用范围 ·{" "}
                  {[
                    ...new Set(
                      look.applies_to.map((s) => numbers.get(s.episode_id)),
                    ),
                  ]
                    .map((n) => (n ? "第 " + n + " 集" : "分集待核对"))
                    .join("、")}
                </Typeset>
              )}
              {look.description && (
                <Typeset className="wrap-anywhere text-muted-foreground">
                  {look.description}
                </Typeset>
              )}
              {look.references?.map(
                (r) =>
                  r.media?.asset_id && (
                    <div
                      key={r.role + ":" + r.media.asset_id}
                      className="relative h-[min(55dvh,28rem)] overflow-hidden rounded-lg bg-muted"
                    >
                      <ProjectMediaPreview
                        id={r.media.asset_id}
                        projectID={pid}
                        kind="image"
                        large
                        fit="contain"
                      />
                    </div>
                  ),
              )}
            </section>
          ))}
        {valid &&
          (generate ||
            (onSheet && (lookID || !looks?.length)) ||
            openCanvas) && (
            <DialogFooter>
              {openCanvas && (
                <Button variant="outline" onClick={() => accept(openCanvas)}>
                  在画布中打开角色
                </Button>
              )}
              {onSheet && (lookID || !looks?.length) && (
                <Button onClick={() => accept(() => onSheet(lookID))}>
                  角色三视图
                </Button>
              )}
              {generate && (
                <Button
                  onClick={() =>
                    accept(() =>
                      generate("请为「" + entry.name + "」生成设定图。"),
                    )
                  }
                >
                  准备生成设定图
                </Button>
              )}
            </DialogFooter>
          )}
      </DialogContent>
    </Dialog>
  );
}
