"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import Link from "next/link";
import {
  cancelTakeover,
  listPlatformTakeovers,
  proposeTakeover,
} from "@/api/identity";
import { useSession } from "@/components/auth/session";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function PlatformTeamTakeover({
  team,
  reload,
  onAction,
}: {
  team: API.PlatformTeam;
  reload: number;
  onAction: (action: ConfirmAction) => void;
}) {
  const { actor } = useSession();
  const [target, setTarget] = useState("");
  const id = team.id!;
  const { data, error, pending, refresh } = useInsightRead(
    actor.id + ":" + id,
    (signal) =>
      listPlatformTakeovers({ id, status: "pending", limit: 1 }, { signal }),
    reload,
  );
  if (pending) return <ContentState state="loading" title="正在读取接管提议" />;
  if (error)
    return (
      <ContentState
        state="error"
        title="接管提议读取失败"
        actions={
          <Button variant="outline" onClick={refresh}>
            重试
          </Button>
        }
      />
    );
  const proposal = data?.items?.[0];
  if (proposal) {
    return (
      <div className="grid gap-2 text-sm">
        <Typeset className="break-all">
          等待账号 {proposal.target_user_id} 确认
        </Typeset>
        {proposal.expires_at && (
          <Typeset className="text-muted-foreground">
            有效期至 {new Date(proposal.expires_at).toLocaleString()}
          </Typeset>
        )}
        {proposal.source_user_id === actor.id && proposal.id && (
          <Button
            variant="outline"
            onClick={() =>
              onAction({
                title: "撤销接管提议",
                effect: "团队仍处于治理冻结状态，成员的积分限制保持不变。",
                reason: true,
                run: (reason, signal) =>
                  cancelTakeover(
                    { id, pid: proposal.id! },
                    { expected_revision: proposal.revision, reason },
                    { signal },
                  ),
              })
            }
          >
            撤销接管提议
          </Button>
        )}
      </div>
    );
  }
  if (team.status === "suspended")
    return <Typeset variant="muted">请先恢复团队，再发起接管。</Typeset>;
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onAction({
          title: "提议接管团队所有权",
          effect:
            "账号 " +
            target +
            " 确认后解除团队冻结。新接任者将先解除积分上限和消费暂停，原所有者复任时限额不变。保留累计用量和归档状态。平台管理员不会获得团队内容权限。",
          reason: true,
          run: (reason, signal, requestID) =>
            proposeTakeover(
              { id },
              {
                target_user_id: target,
                expected_revision: team.revision,
                reason,
              },
              { signal, headers: { "Idempotency-Key": requestID } },
            ),
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor="takeover-account">接管目标账号 ID</FieldLabel>
        <Input
          id="takeover-account"
          required
          pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
          value={target}
          onChange={(e) => setTarget(e.target.value.trim())}
        />
        <FieldDescription>
          可选择已验证的有效成员或已恢复账号的在任所有者。从
          <Link
            href="/admin/users"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            用户管理
          </Link>
          复制账号 ID。
        </FieldDescription>
      </Field>
      <Button>发起接管提议</Button>
    </form>
  );
}
