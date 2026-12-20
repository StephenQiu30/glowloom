"use client";

import { useRef, useState } from "react";
import { installAgentSkill, publishAgentSkill } from "@/api/agent";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FieldSet } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogHeader,
  DialogFooter,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  MethodInputError,
  methodInput,
  publicationCommand,
  validVersion,
} from "./skill-publication";
import { isVersionedSkill } from "./conversation-state";

type Page =
  | { view: "list" }
  | { view: "edit"; base?: API.SkillVersion }
  | {
      view: "confirm";
      item: API.SkillVersion;
      audience: "project" | "marketplace" | "withdrawn";
    };

const audienceLabels = {
  marketplace: "公开发布",
  project: "发布到当前项目",
  withdrawn: "撤回版本",
} as const;

function stateLabel(item: API.SkillVersion) {
  if (item.publication === "withdrawn") return "已撤回";
  if (!item.enabled) return "已停用";
  if (item.publication === "superseded") return "旧版";
  if (item.publication === "current")
    return item.source_kind === "marketplace"
      ? "已公开"
      : item.other_project
        ? "其他项目"
        : "当前项目";
  return "仅自己";
}

export function SkillPublisher({
  projectID,
  skills,
  onClose,
  refresh,
  loading,
  error,
}: {
  projectID: string;
  skills: API.SkillVersion[];
  onClose: () => void;
  refresh: () => void;
  loading: boolean;
  error: boolean;
}) {
  const [page, setPage] = useState<Page>({ view: "list" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mine = skills.filter((s) => s.owned && isVersionedSkill(s));
  const switchPage = (next: Page) => {
    setPage(next);
    setNotice("");
  };
  const back = () => switchPage({ view: "list" });
  async function save(fields: FormData) {
    if (busy || page.view === "list") return;
    setBusy(true);
    setNotice("");
    try {
      if (page.view === "edit") {
        const data = await methodInput(
          fields,
          Array.from(fileInput.current?.files ?? []),
          page.base,
        );
        const key = JSON.stringify(data);
        if (attempt.current?.key !== key)
          attempt.current = { key, id: crypto.randomUUID() };
        await installAgentSkill(
          { pid: projectID },
          { ...data, request_id: attempt.current.id },
        );
      } else {
        const request = publicationCommand(
          projectID,
          page.item,
          page.audience,
          mine,
        );
        await publishAgentSkill(request.params, request.body);
      }
      attempt.current = null;
      back();
      setNotice(
        page.view === "edit"
          ? "已保存为私有版本。"
          : page.audience === "withdrawn"
            ? "已撤回。"
            : "已发布。",
      );
      refresh();
    } catch (reason) {
      setNotice(
        reason instanceof MethodInputError
          ? reason.message
          : "操作未完成，请核对权限、版本和附件后重试。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        onKeyDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>
            {page.view === "edit"
              ? page.base
                ? "添加新版"
                : "新建方法"
              : page.view === "confirm"
                ? audienceLabels[page.audience]
                : "我的方法"}
          </DialogTitle>
          <DialogDescription>
            {page.view === "edit"
              ? "保存后仅自己可用。每个版本包含完整指令和附件。"
              : page.view === "confirm"
                ? page.item.name + " · " + page.item.version
                : "在技能列表中选择方法，即可在本轮使用。"}
          </DialogDescription>
        </DialogHeader>
        {page.view === "list" ? (
          <>
            {error ? (
              <Button variant="outline" onClick={refresh}>
                重试加载
              </Button>
            ) : loading ? (
              <p role="status">读取中…</p>
            ) : mine.length ? (
              <ul className="grid gap-2">
                {mine.map((item) => {
                  const head = mine.find(
                    (s) =>
                      s.skill_id === item.skill_id &&
                      s.publication === "current",
                  );
                  const audience = item.publication
                    ? item.source_kind
                    : head?.source_kind;
                  const editable =
                    !item.other_project &&
                    validVersion.test(item.version ?? "");
                  return (
                    <li
                      key={item.skill_id + "/" + item.version}
                      className="grid min-w-0 gap-1 rounded-lg bg-muted/50 p-3"
                    >
                      <p className="font-medium break-all">
                        {item.name} · {item.version}
                        <span className="ml-2 text-xs text-muted-foreground">
                          {stateLabel(item)}
                        </span>
                      </p>
                      <p className="text-xs wrap-anywhere text-muted-foreground">
                        {item.description}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            switchPage({ view: "edit", base: item })
                          }
                        >
                          添加新版
                        </Button>
                        {editable &&
                          item.enabled &&
                          !head?.other_project &&
                          (!item.publication ||
                            item.publication === "superseded") &&
                          (["project", "marketplace"] as const)
                            .filter((a) => !audience || a === audience)
                            .map((a) => (
                              <Button
                                size="sm"
                                key={a}
                                variant="outline"
                                onClick={() =>
                                  switchPage({
                                    view: "confirm",
                                    item,
                                    audience: a,
                                  })
                                }
                              >
                                {item.publication === "superseded"
                                  ? "回退到此版"
                                  : audienceLabels[a]}
                              </Button>
                            ))}
                        {editable &&
                          (item.publication === "current" ||
                            item.publication === "superseded") && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                switchPage({
                                  view: "confirm",
                                  item,
                                  audience: "withdrawn",
                                })
                              }
                            >
                              撤回
                            </Button>
                          )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">还没有私有方法</p>
            )}
            <DialogFooter>
              <Button
                disabled={loading || error}
                onClick={() => switchPage({ view: "edit" })}
              >
                新建方法
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="grid min-w-0 gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save(new FormData(e.currentTarget));
            }}
          >
            {page.view === "edit" ? (
              <FieldSet className="grid min-w-0 gap-3" disabled={busy}>
                <div className="flex gap-2">
                  <Label className="grid min-w-0 flex-1">
                    方法标识
                    <Input
                      required
                      name="name"
                      readOnly={!!page.base}
                      defaultValue={page.base?.name}
                      maxLength={64}
                      placeholder="dialogue-review"
                    />
                  </Label>
                  <Label className="grid w-24">
                    版本
                    <Input
                      required
                      name="version"
                      maxLength={100}
                      placeholder="1.0.0"
                    />
                  </Label>
                </div>
                <Label className="grid">
                  描述
                  <Input
                    required
                    name="description"
                    maxLength={1000}
                    defaultValue={page.base?.description}
                  />
                </Label>
                <Label className="grid">
                  方法指令
                  <Textarea
                    required
                    name="instructions"
                    rows={5}
                    placeholder="说明如何完成任务，以及如何使用附件。"
                  />
                </Label>
                <Label className="grid">
                  限定工具（选填）
                  <Input
                    name="tools"
                    placeholder="用逗号分隔已获授权的工具名"
                  />
                </Label>
                <Label className="grid min-w-0">
                  静态附件（选填）
                  <Input
                    type="file"
                    multiple
                    accept=".md,.txt,.json,.csv,.png,.jpg,.jpeg,.webp"
                    ref={fileInput}
                  />
                </Label>
                <p className="text-xs text-muted-foreground">
                  文字和表格放入 references/，图片放入 assets/。单个文件限 256
                  KB。
                </p>
              </FieldSet>
            ) : (
              <p className="text-sm">
                {page.audience === "withdrawn"
                  ? "撤回后，其他用户的在途任务也将无法继续使用此版本。再次发布需要新建版本。"
                  : page.audience === "project"
                    ? "当前项目成员可使用完整指令和附件。请确认内容可供成员使用。"
                    : "所有用户都能发现此方法并使用完整指令和附件。请确认其中没有私密资料，且有权公开。"}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={back}
              >
                取消
              </Button>
              <Button disabled={busy || loading || error} type="submit">
                {busy
                  ? "处理中…"
                  : page.view === "edit"
                    ? "保存私有版本"
                    : "确认" + audienceLabels[page.audience]}
              </Button>
            </DialogFooter>
          </form>
        )}
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
