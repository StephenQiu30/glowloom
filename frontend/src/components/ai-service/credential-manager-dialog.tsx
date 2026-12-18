"use client";

import { useState } from "react";
import { KeyRound, Loader2, Plus, RotateCw } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { Badge } from "@/components/ui/badge";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  addAiGatewayChannelCredential,
  updateAiGatewayChannelCredential,
} from "@/api/aiGateway";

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
        rotateTargetID
          ? "新密钥已启用，原密钥已切入排空状态"
          : "已添加新密钥到号池",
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

  async function handleStateChange(
    credID: string,
    state: API.CredentialState,
  ) {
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
            密钥号池管理 · {channel.name}
          </DialogTitle>
          <DialogDescription>
            同一供应商支持配置多把 API Key 分摊限额，支持原地无缝轮换（在途异步任务自动沿用旧密钥查单）。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="divide-y rounded-lg border">
            {credentials.length === 0 ? (
              <p className="text-muted-foreground p-4 text-center text-xs">
                暂无密钥记录
              </p>
            ) : (
              credentials.map((cred) => (
                <div
                  key={cred.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{cred.name}</span>
                      <code className="bg-muted rounded px-1.5 py-0.5 text-xs">
                        ••••{cred.key_last4 || "****"}
                      </code>
                      <Badge
                        variant={
                          cred.state === "active" ? "default" : "secondary"
                        }
                        className="text-[11px]"
                      >
                        {cred.state ? stateLabels[cred.state] : "—"}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground mt-0.5 text-xs">
                      并发 {cred.max_concurrency} · RPM {cred.rpm_limit} · 权重{" "}
                      {cred.weight}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy || !cred.id}
                      onClick={() => cred.id && setRotateTargetID(cred.id)}
                    >
                      <RotateCw className="mr-1 size-3.5" />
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
                      <SelectTrigger className="h-8 w-24 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="active">启用</SelectItem>
                        <SelectItem value="draining">排空</SelectItem>
                        <SelectItem value="disabled">停用</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="space-y-3 rounded-lg border p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">
                {rotateTargetID ? "轮换选中密钥" : "添加新密钥到号池"}
              </span>
              {rotateTargetID && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRotateTargetID("")}
                >
                  改为新增
                </Button>
              )}
            </div>
            <div className="space-y-2">
              <div className="space-y-1">
                <Label htmlFor="cred-name" className="text-xs">
                  备注名（可选）
                </Label>
                <Input
                  id="cred-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="如：团队主 Key / 备用 Key 2"
                />
              </div>
              {isAKSK ? (
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newAK}
                    onChange={(e) => setNewAK(e.target.value)}
                    placeholder="Access Key ID"
                  />
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newSK}
                    onChange={(e) => setNewSK(e.target.value)}
                    placeholder="Secret Access Key"
                  />
                </div>
              ) : (
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={newKey}
                  onChange={(e) => setNewKey(e.target.value)}
                  placeholder="粘贴新 API Key"
                />
              )}
            </div>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={handleAddOrRotate}
            >
              {busy ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Plus className="mr-1.5 size-3.5" />
              )}
              {rotateTargetID ? "确认轮换" : "添加密钥"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
