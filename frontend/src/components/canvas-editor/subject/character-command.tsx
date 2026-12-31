"use client";

import { Typeset } from "@/components/ui/typeset";
import { useId, useRef, useState } from "react";
import { batchSubjects } from "@/api/subjects";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  requireSubjectBatchResult,
  subjectError,
  subjectBatchError,
  type UnifiedSubject,
  type SubjectMedia,
} from "@/components/subjects/unified-contracts";
import {
  saveUnifiedSubject,
  type SubjectSaveOperation,
} from "@/components/subjects/save-unified-subject";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import { canonical } from "@/components/generation/draft-save";
import { RequestError } from "@/lib/request";
import { importCanvasSubjects, subjectConfig } from "./subject-node-state";
import { subjectSaveMatches } from "./subject-save";

const actions = {
  rename: "重命名",
  delete: "删除",
  replace: "替换现有主体",
  copy: "创建副本",
};
export type CharacterCommand = keyof typeof actions;
export const copyName = (name: string) =>
  Array.from(name).slice(0, 17).join("") + " 副本";
export const selectBoundMedia = (media: SubjectMedia) => ({
  asset_id: media.asset_id,
  binding_id: media.binding_id,
});
export function CharacterCommandDialog({
  subject,
  action,
  client,
  checkOwner,
  onClose,
  onDone,
}: {
  subject: UnifiedSubject;
  action: CharacterCommand;
  client: CanvasYjsLiveSession;
  checkOwner: () => void;
  onClose: () => void;
  onDone: (subject?: UnifiedSubject) => void;
}) {
  const fieldId = useId();
  const { context, lifetime, current } = useRequestDialogContext(
    onClose,
    subject.owner_scope_id,
  );
  const [name, setName] = useState(
    action === "copy" ? copyName(subject.name) : subject.name,
  );
  const [targets] = useState(
    () =>
      client
        .getSnapshot()
        .document?.nodes.filter((n) => n.type === "subject") ?? [],
  );
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const lock = useRef(false);
  const prepared = useRef<SubjectSaveOperation | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const applied = useRef(false);
  const rename = action === "rename" || action === "copy";
  async function submit() {
    const signal = lifetime.current;
    if (!signal || signal.aborted || lock.current || !context.isCurrent())
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      checkOwner();
      if (action === "delete") {
        const items = [{ id: subject.id, expected_revision: subject.revision }];
        const result = requireSubjectBatchResult(
          await batchSubjects(
            { action: "delete", items },
            { signal, headers: { "Idempotency-Key": key } },
          ),
          items,
        );
        if (result.items[0].status !== "succeeded")
          throw new Error(subjectBatchError(result.items[0].code));
      } else if (action === "replace") {
        const graph = client.getSnapshot().document;
        if (!graph || !target) throw new Error("请选择要替换的主体");
        if (!applied.current) {
          const initial = targets.find((node) => node.id === target);
          const now = graph.nodes.find((node) => node.id === target);
          if (
            !now ||
            !initial ||
            initial.title !== now.title ||
            canonical(subjectConfig(initial)) !== canonical(subjectConfig(now))
          )
            throw new Error("目标主体已变化，请重新选择");
          const next = importCanvasSubjects(graph, target, [subject]).graph;
          if (!client.canAccept(next)) throw new Error("画布当前不可编辑");
          client.change(next, true);
          applied.current = true;
        }
        await client.waitForSavedSnapshot(
          checkOwner,
          signal,
          subjectSaveMatches(client, target, {
            title: subject.name,
            config: {
              version: 1,
              subject_id: subject.id,
              version_id: subject.version_id,
            },
          }),
        );
      } else {
        if (!name.trim() || Array.from(name.trim()).length > 20)
          throw new Error("请输入 1 至 20 个字符");
        const copy = action === "copy";
        const op = (prepared.current ??= {
          key,
          context: context.signal,
          id: copy ? undefined : subject.id,
          body: {
            expected_revision: copy ? 0 : subject.revision,
            name: name.trim(),
            description: subject.description,
            type: subject.type,
            primary: selectBoundMedia(subject.primary),
            references: subject.references.map(selectBoundMedia),
            ...(subject.voice
              ? {
                  voice: {
                    name: subject.voice.name,
                    ...selectBoundMedia(subject.voice.media),
                  },
                }
              : {}),
          },
        });
        const saved = await saveUnifiedSubject(
          op,
          subject.owner_scope_id,
          signal,
          context.isCurrent,
        );
        if (saved && context.isCurrent() && !signal.aborted) onDone(saved);
        return;
      }
      if (context.isCurrent() && !signal.aborted) onDone();
    } catch (e) {
      if (!signal.aborted) {
        const rejected =
          e instanceof RequestError &&
          e.status >= 400 &&
          e.status < 500 &&
          !prepared.current?.saved;
        if (rejected) prepared.current = null;
        setUncertain(
          applied.current ||
            !!prepared.current ||
            (action === "delete" && !rejected),
        );
        setError(
          e instanceof RequestError
            ? subjectError(e)
            : e instanceof Error
              ? e.message
              : "操作失败，请重试",
        );
      }
    } finally {
      lock.current = false;
      if (signal.aborted && context.isCurrent()) {
        setUncertain(
          applied.current || !!prepared.current || action === "delete",
        );
      }
      setBusy(false);
    }
  }
  if (!current) return null;
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !busy) onClose();
      }}
    >
      <DialogContent
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        showCloseButton={!busy}
        aria-describedby={undefined}
      >
        <DialogTitle>{actions[action]}</DialogTitle>
        {action === "delete" && (
          <DialogDescription>
            确认从当前空间的主体库删除「{subject.name}」？删除后将无法继续引用。
          </DialogDescription>
        )}
        {rename && (
          <>
            <Label htmlFor={fieldId}>角色名称</Label>
            <Input
              id={fieldId}
              value={name}
              disabled={busy || uncertain}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) =>
                setName(Array.from(e.target.value).slice(0, 20).join(""))
              }
            />
          </>
        )}
        {action === "replace" && (
          <>
            <DialogDescription>
              将画布上选定的主体替换为「{subject.name}」。
            </DialogDescription>
            {targets.length ? (
              <Select
                value={target}
                disabled={busy || uncertain}
                onValueChange={setTarget}
              >
                <SelectTrigger aria-label="画布主体">
                  <SelectValue placeholder="选择画布主体" />
                </SelectTrigger>
                <SelectContent>
                  {targets.map((node) => (
                    <SelectItem key={node.id} value={node.id}>
                      {node.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Typeset role="status">当前画布还没有主体</Typeset>
            )}
          </>
        )}
        {error && <FeedbackToast message={error} />}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant={action === "delete" ? "destructive" : "default"}
            disabled={
              busy ||
              (rename && !name.trim()) ||
              (action === "replace" && !target)
            }
            onClick={() => void submit()}
          >
            {uncertain ? "重试" : actions[action]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
