"use client";

import { Typeset } from "@/components/ui/typeset";
import { useId, useRef, useState } from "react";
import useSWR from "swr";
import {
  deleteAgentMemoryPreference,
  listAgentMemoryPreferences,
  upsertAgentMemoryPreference,
} from "@/api/agent";

type AgentPreferenceScope = "actor" | "project";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/feedback/notification";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";

const STARTER_EXAMPLES: ReadonlyArray<{
  scope: AgentPreferenceScope;
  key: string;
  value: string;
}> = [
  {
    scope: "actor",
    key: "输出风格",
    value: "先给结论再展开要点，控制篇幅简洁",
  },
  {
    scope: "project",
    key: "分镜节奏",
    value: "默认按 9:16 竖屏强钩子节奏拆镜",
  },
  { scope: "project", key: "对白风格", value: "短句为主，减少解释性说教" },
];

export function PersonalMemoryDialog({
  projectID,
  onClose,
  onOpenProjectMemory,
}: {
  projectID: string;
  onClose: () => void;
  onOpenProjectMemory?: () => void;
}) {
  const fieldID = useId();
  const [scope, setScope] = useState<AgentPreferenceScope>("project");
  const [prefKey, setPrefKey] = useState("");
  const [prefValue, setPrefValue] = useState("");
  const [editing, setEditing] = useState<API.AgentMemoryPreference>();
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const busy = useRef(false);

  const { data, error, mutate } = useSWR(
    ["agent-memory-preferences", projectID],
    ([, pid]) => listAgentMemoryPreferences({ pid }),
  );

  const trimmedKey = prefKey.trim();
  const trimmedValue = prefValue.trim();
  const keyLen = Array.from(trimmedKey).length;
  const valueLen = Array.from(trimmedValue).length;
  const canSubmit =
    !!data &&
    !error &&
    keyLen >= 1 &&
    keyLen <= 64 &&
    valueLen >= 1 &&
    valueLen <= 500;

  const projectPrefs = data?.project_preferences ?? [];
  const actorPrefs = data?.actor_preferences ?? [];
  const totalCount = projectPrefs.length + actorPrefs.length;

  async function handleSave() {
    if (busy.current || !canSubmit) return;
    busy.current = true;
    setSaving(true);
    try {
      const target =
        editing?.scope === scope && editing.pref_key === trimmedKey
          ? editing
          : undefined;
      if (target && (!target.id || !target.updated_at))
        throw new Error("请重新打开偏好后编辑。");
      await upsertAgentMemoryPreference(
        { pid: projectID },
        {
          scope,
          pref_key: trimmedKey,
          pref_value: trimmedValue,
          ...(target
            ? { expected_id: target.id, expected_updated_at: target.updated_at }
            : { create_only: true }),
        },
      );
      setEditing(undefined);
      setPrefKey("");
      setPrefValue("");
      toast.success("已保存个人偏好，将在下一轮对话中生效。");
      void mutate();
    } catch (cause) {
      toast.error(
        cause instanceof RequestError && cause.status === 409
          ? "偏好已变更，请从列表选择最新条目后操作。"
          : readErrorMessage(cause),
      );
      void mutate();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function handleDelete(item: API.AgentMemoryPreference) {
    if (busy.current || !item.id || !item.updated_at) return;
    busy.current = true;
    setDeletingId(item.id);
    try {
      const result = await deleteAgentMemoryPreference({
        pid: projectID,
        prefId: item.id,
        expected_updated_at: item.updated_at,
      });
      if (!result.deleted || result.id !== item.id)
        throw new Error("偏好已变更，请刷新后核对。");
      if (item.id === editing?.id) {
        setEditing(undefined);
        setPrefKey("");
        setPrefValue("");
      }
      toast.success(`已遗忘偏好「${item.pref_key ?? ""}」。`);
      void mutate();
    } catch (cause) {
      toast.error(
        cause instanceof RequestError && cause.status === 409
          ? "偏好已变更，请从列表选择最新条目后操作。"
          : readErrorMessage(cause),
      );
      void mutate();
    } finally {
      busy.current = false;
      setDeletingId(null);
    }
  }

  function handleEdit(item: API.AgentMemoryPreference) {
    setEditing(item);
    setScope(item.scope === "actor" ? "actor" : "project");
    setPrefKey(item.pref_key ?? "");
    setPrefValue(item.pref_value ?? "");
  }

  function renderList(
    title: string,
    hint: string,
    items: API.AgentMemoryPreference[],
  ) {
    return (
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Typeset as="h3" variant="label">
            {title}
          </Typeset>
          <Typeset as="span" variant="caption">
            {hint}
          </Typeset>
        </div>
        {items.length === 0 ? (
          <Typeset variant="caption">暂无条目</Typeset>
        ) : (
          <ul className="divide-y rounded-lg border px-3">
            {items.map((item) => (
              <li key={item.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Typeset as="span" variant="label">
                    {item.pref_key}
                  </Typeset>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={
                        saving || !item.updated_at || deletingId === item.id
                      }
                      onClick={() => handleEdit(item)}
                    >
                      编辑
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={
                        saving || !item.updated_at || deletingId === item.id
                      }
                      onClick={() => void handleDelete(item)}
                    >
                      {deletingId === item.id ? "遗忘中…" : "遗忘"}
                    </Button>
                  </div>
                </div>
                <Typeset
                  variant="muted"
                  className="break-words whitespace-pre-wrap"
                >
                  {item.pref_value}
                </Typeset>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy.current) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>个人记忆与偏好</DialogTitle>
          <DialogDescription>
            仅对你自己可见。同名偏好以「本项目个人偏好」覆盖「全局偏好」；若与团队「项目记忆」冲突，始终以团队项目约定为准。
          </DialogDescription>
        </DialogHeader>

        {onOpenProjectMemory && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            <Typeset as="span">
              需要团队成员共同遵守的创作红线，请维护在项目记忆中。
            </Typeset>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenProjectMemory}
            >
              打开项目记忆
            </Button>
          </div>
        )}

        {error ? (
          <Typeset variant="body" role="alert" className="text-destructive">
            {readErrorMessage(error)}
          </Typeset>
        ) : !data ? (
          <Typeset variant="muted" role="status">
            正在读取个人偏好…
          </Typeset>
        ) : (
          <div className="space-y-4">
            {renderList(
              "本项目个人偏好",
              `${projectPrefs.length}/30 · 仅当前项目生效`,
              projectPrefs,
            )}
            {renderList(
              "全局个人偏好",
              `${actorPrefs.length}/50 · 跨项目生效`,
              actorPrefs,
            )}
            {totalCount === 0 && (
              <div className="space-y-2 rounded-lg border border-dashed p-3">
                <Typeset variant="caption" className="font-medium">
                  快速填入示例偏好：
                </Typeset>
                <div className="flex flex-wrap gap-1.5">
                  {STARTER_EXAMPLES.map((example) => (
                    <Button
                      key={example.key}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditing(undefined);
                        setScope(example.scope);
                        setPrefKey(example.key);
                        setPrefValue(example.value);
                      }}
                    >
                      {example.key}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {!error && (
          <form
            className="space-y-3 border-t pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={scope === "project" ? "default" : "outline"}
                disabled={saving}
                onClick={() => setScope("project")}
              >
                仅当前项目
              </Button>
              <Button
                type="button"
                size="sm"
                variant={scope === "actor" ? "default" : "outline"}
                disabled={saving}
                onClick={() => setScope("actor")}
              >
                全局生效
              </Button>
            </div>
            <div className="space-y-1">
              <Label htmlFor={fieldID + "-key"}>偏好主题（1–64 字）</Label>
              <Input
                id={fieldID + "-key"}
                value={prefKey}
                maxLength={64}
                placeholder="例如：输出风格、分镜比例、对白节奏"
                disabled={saving}
                onChange={(event) => setPrefKey(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={fieldID + "-value"}>偏好内容（1–500 字）</Label>
              <Textarea
                id={fieldID + "-value"}
                value={prefValue}
                maxLength={500}
                placeholder="例如：优先用表格输出分镜景别与时长，并给出节奏说明"
                disabled={saving}
                onChange={(event) => setPrefValue(event.target.value)}
              />
            </div>
            {valueLen > 500 && (
              <Typeset role="status" className="text-xs text-destructive">
                请将偏好内容控制在 500 字以内。
              </Typeset>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!canSubmit || saving}>
                {saving ? "保存中…" : "保存偏好"}
              </Button>
              {(prefKey || prefValue) && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => {
                    setEditing(undefined);
                    setPrefKey("");
                    setPrefValue("");
                  }}
                >
                  清空
                </Button>
              )}
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
