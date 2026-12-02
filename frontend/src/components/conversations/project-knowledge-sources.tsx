"use client";
import { useId, useRef, useState } from "react";
import useSWR from "swr";
import { listMediaLibrary } from "@/api/media";
import {
  listProjectKnowledgeSources,
  registerProjectKnowledgeSource,
  publishProjectKnowledgeSource,
  retryProjectKnowledgeSource,
  withdrawProjectKnowledgeSource,
} from "@/api/projectKnowledge";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";
const states: Record<string, string> = {
  queued: "待处理",
  indexing: "处理中",
  ready: "待发布",
  published: "已发布",
  failed: "处理失败",
  withdrawn: "已撤回",
};
export function ProjectKnowledgeSources({
  projectID,
  writable,
}: {
  projectID: string;
  writable: boolean;
}) {
  const assetSelect = useId();
  const [page, setPage] = useState(1),
    [cursors, setCursors] = useState<string[]>([]),
    [assetID, setAssetID] = useState("");
  const [feedback, setFeedback] = useState(""),
    [busy, setBusy] = useState(false);
  const lock = useRef(false),
    attempt = useRef<{ body: string; key: string } | null>(null);
  const cursor = cursors.at(-1);
  const sources = useSWR(
    ["project-sources", projectID, cursor, writable] as const,
    ([, pid, after, edit]) =>
      listProjectKnowledgeSources({
        pid,
        cursor: after,
        ...(edit ? { view: "maintenance" } : {}),
      }),
    {
      refreshInterval: (data) =>
        data?.items.some(
          (s) => s.status === "queued" || s.status === "indexing",
        )
          ? 3000
          : 0,
    },
  );
  const assets = useSWR(
    writable ? (["project-text-assets", projectID, page] as const) : null,
    ([, pid, n]) =>
      listMediaLibrary({
        scope: "project",
        project_id: pid,
        kind: "text",
        catalog_state: "active",
        page: n,
        page_size: 20,
      }),
  );
  const asset = assets.data?.items?.find((item) => item.id === assetID);
  async function change(
    action: "register" | "publish" | "retry" | "withdraw",
    source?: API.TextSource,
  ) {
    if (lock.current || !writable) return;
    const base = { pid: projectID },
      rev = source?.revision;
    const keyBody = JSON.stringify([
      projectID,
      action,
      source?.id,
      rev,
      source?.candidate_version_id,
      action === "register" ? [asset?.id, asset?.revision] : null,
    ]);
    if (attempt.current?.body !== keyBody)
      attempt.current = { body: keyBody, key: crypto.randomUUID() };
    const opts = {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": attempt.current.key,
      },
    };
    lock.current = true;
    setBusy(true);
    setFeedback("");
    try {
      if (action === "register" && asset?.id && asset.revision)
        await registerProjectKnowledgeSource(
          base,
          { asset_id: asset.id, asset_revision: asset.revision },
          opts,
        );
      else if (source) {
        const p = { ...base, id: source.id },
          body = {
            expected_revision: source.revision,
            version_id: source.candidate_version_id,
          };
        if (action === "withdraw")
          await withdrawProjectKnowledgeSource(
            p,
            { expected_revision: source.revision },
            opts,
          );
        else if (action === "publish")
          await publishProjectKnowledgeSource(p, body, opts);
        else if (action === "retry")
          await retryProjectKnowledgeSource(p, body, opts);
      } else return;
      attempt.current = null;
      setFeedback(
        {
          register: "已纳入处理。",
          publish: "已发布。",
          retry: "已提交重试。",
          withdraw: "已撤回。",
        }[action],
      );
      await sources.mutate();
    } catch (e) {
      setFeedback(readErrorMessage(e));
      if (e instanceof RequestError && e.status === 409) {
        void sources.mutate();
        void assets.mutate();
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-3">
      {writable && (
        <div className="grid gap-2">
          <div>
            <Label htmlFor={assetSelect}>纳入项目文本</Label>
            <NativeSelect
              className="w-full"
              id={assetSelect}
              value={assetID}
              onChange={(e) => setAssetID(e.target.value)}
            >
              <NativeSelectOption value="">选择项目文本素材</NativeSelectOption>
              {assets.data?.items
                ?.filter((a) => a.id && a.revision)
                .map((a) => (
                  <NativeSelectOption key={a.id} value={a.id}>
                    {a.title}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          </div>
          {assets.error && <p role="alert">{readErrorMessage(assets.error)}</p>}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!asset?.id || busy}
              onClick={() => void change("register")}
            >
              纳入此版本
            </Button>
            {page > 1 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPage(page - 1);
                  setAssetID("");
                }}
              >
                上一页素材
              </Button>
            )}
            {page * 20 < (assets.data?.total ?? 0) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPage(page + 1);
                  setAssetID("");
                }}
              >
                下一页素材
              </Button>
            )}
          </div>
        </div>
      )}
      {sources.error ? (
        <p role="alert">{readErrorMessage(sources.error)}</p>
      ) : sources.isLoading ? (
        <p role="status">正在读取资料…</p>
      ) : !sources.data?.items.length ? (
        <p>暂无已纳入的项目文本。</p>
      ) : (
        <ul className="divide-y">
          {sources.data.items.map((s) => (
            <li key={s.id} className="grid gap-1 py-2">
              <span>
                {s.title} · {states[s.status] ?? s.status}
              </span>
              {s.published_version_id &&
                s.published_version_id !== s.candidate_version_id && (
                  <small>上一版仍可检索</small>
                )}
              {writable && (
                <div className="flex gap-2">
                  {s.status === "ready" && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => void change("publish", s)}
                    >
                      发布
                    </Button>
                  )}
                  {s.status === "failed" && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => void change("retry", s)}
                    >
                      重试处理
                    </Button>
                  )}
                  {s.status !== "withdrawn" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void change("withdraw", s)}
                    >
                      撤回资料
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        {cursors.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            上一页资料
          </Button>
        )}
        {sources.data?.next_cursor && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (sources.data?.next_cursor)
                setCursors([...cursors, sources.data.next_cursor]);
            }}
          >
            下一页资料
          </Button>
        )}
      </div>
      {feedback && <p role="status">{feedback}</p>}
    </div>
  );
}
