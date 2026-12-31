"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { Activity, KeyRound, Plus, RotateCw } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  addAiGatewayChannelCredential,
  updateAiGatewayChannelCredential,
} from "@/api/aiGateway";
import { testAiGatewayCredential } from "./gateway-admin";

const stateLabels: Record<API.CredentialState, string> = {
  active: "启用中",
  draining: "排空中",
  disabled: "已停用",
};

export function CredentialManagerDialog({
  channel,
  open,
  onOpenChange,
  onChanged,
}: {
  channel?: API.Channel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => Promise<void> | void;
}) {
  const [newName, setNewName] = useState("");
  const [newKey, setNewKey] = useState("");
  const [newAK, setNewAK] = useState("");
  const [newSK, setNewSK] = useState("");
  const [rotateTargetID, setRotateTargetID] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [testingID, setTestingID] = useState<string | null>(null);

  async function handleTestCredential(credID: string) {
    if (!channel?.id) return;
    setTestingID(credID);
    try {
      const res = await testAiGatewayCredential(channel.id, credID);
      if (res.ok) {
        toast.success(
          `密钥验证通过（${res.latency_ms}ms，发现 ${res.model_count ?? 0} 个模型）`,
        );
        await onChanged();
      } else {
        toast.error(
          `密钥测试失败（${res.status_code ?? "异常"}）：${res.error_message || "请检查密钥或额度"}`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "密钥测试失败");
    } finally {
      setTestingID(null);
    }
  }

  if (!channel) return null;
  const isAKSK = channel.api_format === "volcengine_music";
  const credentials = channel.credentials ?? [];

  async function handleAddOrRotate() {
    if (!channel?.id) return;
    if (isAKSK && (!newAK.trim() || !newSK.trim())) {
      toast.error("请填写 Access Key ID 和 Secret Key");
      return;
    }
    if (!isAKSK && !newKey.trim()) {
      toast.error("请填写新 API Key");
      return;
    }
    setBusy(true);
    try {
      await addAiGatewayChannelCredential(
        { id: channel.id },
        {
          name: newName.trim() || (rotateTargetID ? "轮换密钥" : "备用密钥"),
          ...(isAKSK
            ? { access_key_id: newAK.trim(), secret_key: newSK.trim() }
            : { api_key: newKey.trim() }),
          ...(rotateTargetID ? { rotate_credential_id: rotateTargetID } : {}),
        },
      );
      toast.success(
        rotateTargetID ? "新密钥已启用，原密钥已切入排空状态" : "已添加新密钥",
      );
      setNewName("");
      setNewKey("");
      setNewAK("");
      setNewSK("");
      setRotateTargetID("");
      await onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleStateChange(credID: string, state: API.CredentialState) {
    if (!channel?.id) return;
    setBusy(true);
    try {
      await updateAiGatewayChannelCredential(
        { id: channel.id, cred_id: credID },
        { state },
      );
      toast.success("密钥状态已更新");
      await onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-4" />
            密钥管理 · {channel.name}
          </DialogTitle>
          <DialogDescription>
            同一供应商支持配置多把 API Key
            分摊限额，支持原地无缝轮换（在途异步任务自动沿用旧密钥查单）。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {credentials.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <KeyRound />
                </EmptyMedia>
                <EmptyTitle>暂无密钥记录</EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="divide-y rounded-lg border">
              {credentials.map((cred) => (
                <div
                  key={cred.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <Typeset as="span" variant="label">
                        {cred.name}
                      </Typeset>
                      <Typeset
                        as="code"
                        className="rounded bg-muted px-1.5 py-0.5 text-xs"
                      >
                        ••••{cred.key_last4 || "****"}
                      </Typeset>
                      <Badge
                        variant={
                          cred.state === "active" ? "default" : "secondary"
                        }
                      >
                        {cred.state ? stateLabels[cred.state] : "—"}
                      </Badge>
                    </div>
                    <Typeset variant="caption" className="tabular-nums">
                      并发 {cred.max_concurrency} · RPM {cred.rpm_limit} · 权重{" "}
                      {cred.weight}
                    </Typeset>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy || testingID === cred.id || !cred.id}
                      onClick={() =>
                        cred.id && void handleTestCredential(cred.id)
                      }
                    >
                      {testingID === cred.id ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <Activity data-icon="inline-start" />
                      )}
                      测试
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy || !cred.id}
                      onClick={() => cred.id && setRotateTargetID(cred.id)}
                    >
                      <RotateCw data-icon="inline-start" />
                      轮换
                    </Button>
                    <Select
                      value={cred.state ?? "active"}
                      disabled={busy || !cred.id}
                      onValueChange={(v) =>
                        cred.id &&
                        void handleStateChange(
                          cred.id,
                          v as API.CredentialState,
                        )
                      }
                    >
                      <SelectTrigger size="sm" className="w-24">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="active">启用</SelectItem>
                          <SelectItem value="draining">排空</SelectItem>
                          <SelectItem value="disabled">停用</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ))}
            </div>
          )}

          <Card size="sm">
            <CardHeader>
              <CardTitle>
                {rotateTargetID ? "轮换选中密钥" : "添加新密钥"}
              </CardTitle>
              {rotateTargetID && (
                <CardAction>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setRotateTargetID("")}
                  >
                    改为新增
                  </Button>
                </CardAction>
              )}
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <FieldGroup className="gap-3">
                <Field>
                  <FieldLabel htmlFor="cred-name" className="text-xs">
                    备注名（可选）
                  </FieldLabel>
                  <Input
                    id="cred-name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="如：团队主 Key / 备用 Key 2"
                  />
                </Field>
                {isAKSK ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Field>
                      <FieldLabel htmlFor="cred-ak" className="sr-only">
                        Access Key ID
                      </FieldLabel>
                      <Input
                        id="cred-ak"
                        type="password"
                        autoComplete="new-password"
                        value={newAK}
                        onChange={(e) => setNewAK(e.target.value)}
                        placeholder="Access Key ID"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="cred-sk" className="sr-only">
                        Secret Access Key
                      </FieldLabel>
                      <Input
                        id="cred-sk"
                        type="password"
                        autoComplete="new-password"
                        value={newSK}
                        onChange={(e) => setNewSK(e.target.value)}
                        placeholder="Secret Access Key"
                      />
                    </Field>
                  </div>
                ) : (
                  <Field>
                    <FieldLabel htmlFor="cred-api-key" className="sr-only">
                      API Key
                    </FieldLabel>
                    <Input
                      id="cred-api-key"
                      type="password"
                      autoComplete="new-password"
                      value={newKey}
                      onChange={(e) => setNewKey(e.target.value)}
                      placeholder="粘贴新 API Key"
                    />
                  </Field>
                )}
              </FieldGroup>
              <div>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={handleAddOrRotate}
                >
                  {busy ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Plus data-icon="inline-start" />
                  )}
                  {rotateTargetID ? "确认轮换" : "添加密钥"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </DialogContent>
    </Dialog>
  );
}
