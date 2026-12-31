"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import useSWR from "swr";
import {
  listProductPlacements,
  shareProductBrief,
  withdrawProductBrief,
} from "@/api/productBrief";
import { ProjectTakePicker } from "@/components/assets/project-take-picker";
import { ProjectPicker } from "@/components/projects/project-picker";
import { isProjectID, type Project } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import type { ImagePin } from "./product-form";
import { useProductCommand } from "./product";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";

export function ProductShare({
  pid,
  owner,
  brief,
  onWithdraw,
}: {
  pid: string;
  owner: string;
  brief: API.ProductBrief;
  onWithdraw: () => Promise<void>;
}) {
  const [target, setTarget] = useState<Project | null>(null);
  const [image, setImage] = useState<ImagePin>();
  const [confirm, setConfirm] = useState("");
  const params = { pid, bid: brief.id };
  const grants = useSWR([owner, pid, brief.id, "product-shares"], () =>
    listProductPlacements(params),
  );
  const { submit, error, busy } = useProductCommand();
  const shared = grants.data?.some((g) => g.project_id === target?.id);
  function revoke(placement: string, label: string) {
    if (confirm !== placement)
      return (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => setConfirm(placement)}
        >
          {label}
        </Button>
      );
    return (
      <div className="grid gap-2 text-sm">
        <Typeset>
          {placement === brief.id
            ? "此版本及全部共享将停止用于新创作。"
            : "目标项目将无法继续使用此版本。"}
        </Typeset>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() =>
              void submit({ placement }, async () => {
                await withdrawProductBrief({ ...params, placement });
                setConfirm("");
                if (placement === brief.id) await onWithdraw();
                else await grants.mutate();
              })
            }
          >
            确认撤回
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirm("")}
          >
            取消
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      {!brief.unavailable && (
        <>
          <Typeset>
            共享此版本的商品信息和核准卖点。请在目标项目选择相同的包装图。
          </Typeset>
          <div aria-label="共享目标" role="group">
            <ProjectPicker
              compact
              value={target}
              disabled={busy}
              onChange={(p) => {
                setTarget(p);
                setImage(undefined);
                setConfirm("");
              }}
            />
          </div>
          {target?.id === pid ? (
            <Typeset as="span">请选择其他项目。</Typeset>
          ) : (
            target &&
            !shared && (
              <>
                <ProjectTakePicker
                  key={target.id}
                  owner={owner}
                  title="目标包装"
                  projectID={target.id}
                  kind="image"
                  disabled={busy}
                  onAdopt={(image_id, image_revision) =>
                    setImage({ image_id, image_revision })
                  }
                />
                {image && (
                  <Button
                    size="sm"
                    disabled={busy || !grants.data}
                    onClick={() => {
                      const fields = { target_project_id: target.id, ...image };
                      void submit(
                        { bid: brief.id, ...fields },
                        async (request_id) => {
                          const result = await shareProductBrief(params, {
                            ...fields,
                            request_id,
                          });
                          if (
                            result.project_id !== target.id ||
                            !isProjectID(result.id)
                          )
                            throw new Error("invalid placement");
                          await grants.mutate();
                          setImage(undefined);
                        },
                      );
                    }}
                  >
                    确认共享此版本
                  </Button>
                )}
              </>
            )
          )}
        </>
      )}
      {grants.data?.map((g) => (
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-1"
          key={g.id}
        >
          <Typeset
            as="span"
            className="max-w-full truncate"
            title={g.project_id}
          >
            已共享 ·{" "}
            {target?.id === g.project_id
              ? target.name
              : g.project_id.slice(0, 8)}
          </Typeset>
          {revoke(g.id, "撤回共享")}
        </div>
      ))}
      {revoke(brief.id, "撤回此版本")}
      {(grants.error || error) && (
        <FeedbackToast message={error || readErrorMessage(grants.error)} />
      )}
    </div>
  );
}
