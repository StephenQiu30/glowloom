"use client";

import { Typeset } from "@/components/ui/typeset";
import { useRef, useState } from "react";
import { adoptProductTake, changePackaging } from "@/api/agent";
import { ProjectTakePicker } from "@/components/assets/project-take-picker";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { briefLabel, replacements, useBriefs } from "./product";

export function ProductShots({
  params,
  preview,
  refresh,
  disabled,
}: {
  params: { pid: string; sid: string; rid: string };
  preview: API.SceneTimeline;
  refresh: () => Promise<void>;
  disabled: boolean;
}) {
  const owner = params.sid + "/" + params.rid;
  const [target, choose] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const [error, setError] = useState("");
  const items = useBriefs(owner, params.pid);
  const current = items.data?.find(
    (b) => !b.unavailable && b.id === preview.product_brief_id,
  );
  const options = current ? replacements(current, items.data ?? []) : [];
  const next = options.find((b) => b.id === target);
  const middle = preview.shots?.[1];
  async function update(save: () => Promise<unknown>) {
    if (active.current || disabled) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      await save();
      choose("");
    } catch (reason) {
      setError(
        reason instanceof RequestError && reason.status === 409
          ? "分镜、素材或时间线已变化，请核对原片段和轨道锁定状态。"
          : readErrorMessage(reason),
      );
    } finally {
      try {
        await refresh();
      } finally {
        active.current = false;
        setBusy(false);
      }
    }
  }
  if (items.error)
    return <Typeset role="alert">{readErrorMessage(items.error)}</Typeset>;
  if (!current)
    return (
      <Typeset role="status">
        {items.isLoading ? "正在读取包装…" : "商品版本已不可用。"}
      </Typeset>
    );
  const block = busy || disabled;
  return (
    <section className="grid min-w-0 gap-2 text-sm" aria-label="商品镜头">
      <Typeset className="wrap-anywhere">
        第二镜包装 · {current.packaging} · {current.brand_color}
      </Typeset>
      {middle?.shot_digest && middle.node_id && options.length > 0 && (
        <div className="flex min-w-0 flex-wrap gap-1">
          <OptionSelect
            size="sm"
            label="更换第二镜包装"
            value={target}
            options={[
              { value: "", label: "选择新包装" },
              ...options.map((b) => ({ value: b.id, label: briefLabel(b) })),
            ]}
            onValueChange={choose}
            disabled={block}
          />
          <Button
            size="sm"
            disabled={!next || block}
            onClick={() => {
              if (next && isProjectID(middle.node_id) && middle.shot_digest) {
                const choice = {
                  node_id: middle.node_id,
                  shot_digest: middle.shot_digest,
                  previous_brief_id: current.id,
                  brief_id: next.id,
                };
                void update(() => changePackaging(params, choice));
              }
            }}
          >
            只更换第二镜包装
          </Button>
        </div>
      )}
      {preview.shots?.map((shot, index) => {
        if (!isProjectID(shot.node_id) || !shot.shot_digest) return null;
        const node_id = shot.node_id,
          shot_digest = shot.shot_digest;
        return (
          <div
            key={node_id}
            className="flex min-w-0 flex-wrap items-center gap-1"
          >
            <Typeset as="span">第{index + 1}镜</Typeset>
            <ProjectTakePicker
              key={shot_digest}
              owner={owner}
              title={`第${index + 1}镜`}
              projectID={params.pid}
              disabled={block}
              onAdopt={(asset_id, revision) => {
                const choice = {
                  node_id,
                  shot_digest,
                  asset_id,
                  revision,
                  ...(shot.asset_id
                    ? {
                        previous_asset_id: shot.asset_id,
                        previous_revision: shot.revision,
                      }
                    : {}),
                };
                void update(() => adoptProductTake(params, choice));
              }}
            />
          </div>
        );
      })}
      {error && (
        <FeedbackToast message={error} onDismiss={() => setError("")} />
      )}
    </section>
  );
}
