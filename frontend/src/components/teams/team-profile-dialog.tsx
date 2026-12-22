"use client";

import { ImagePlus } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { getTeam, renameTeam, teamAvatar } from "@/api/identity";
import {
  AVATAR_FILE_ACCEPT,
  avatarFileError,
  BoundAvatar,
  uploadAvatarFile,
} from "@/components/account/avatar-editor";
import { useAvatarStoreApi } from "@/components/account/avatar-store";
import { authErrorMessage } from "@/components/auth/contracts";
import { toast } from "@/components/feedback/notification";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RequestError } from "@/lib/request";

export function TeamProfileDialog({
  team,
  open,
  onOpenChange,
  returnFocusRef,
  onSaved,
}: {
  team: API.TeamView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  onSaved: (updated: API.TeamView) => void;
}) {
  const [pending, setPending] = useState(false);

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          const trigger = returnFocusRef.current;
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>编辑团队</DialogTitle>
        </DialogHeader>
        <TeamProfileForm
          key={team.id}
          team={team}
          pending={pending}
          setPending={setPending}
          onCancel={() => onOpenChange(false)}
          onSaved={(updated) => {
            onSaved(updated);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function TeamProfileForm({
  team,
  pending,
  setPending,
  onCancel,
  onSaved,
}: {
  team: API.TeamView;
  pending: boolean;
  setPending: (pending: boolean) => void;
  onCancel: () => void;
  onSaved: (updated: API.TeamView) => void;
}) {
  const nameID = useId();
  const avatarID = useId();
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const uploaded = useRef<{ file: File; id: string } | null>(null);
  const avatars = useAvatarStoreApi();
  // A background refresh must not advance the version under a pending edit.
  const [base, setBase] = useState(team);
  const [name, setName] = useState<string>();
  const [avatar, setAvatar] = useState<{ file: File; url: string } | null>();
  const [avatarError, setAvatarError] = useState("");
  const [error, setError] = useState("");
  const value = name ?? base.name;
  const trimmed = value.trim();
  const changedName = trimmed !== base.name;
  const changedAvatar =
    avatar === null ? Boolean(base.avatar_asset_id) : Boolean(avatar);
  const size = [...trimmed].length;
  const canSave =
    base.capabilities.includes("team:manage") &&
    !avatarError &&
    size >= 2 &&
    size <= 50 &&
    (changedName || changedAvatar);
  const avatarKey = `team:${team.id}`;
  const previewURL = avatar?.url;

  useEffect(() => () => request.current?.abort(), []);
  useEffect(
    () => () => {
      if (previewURL) URL.revokeObjectURL(previewURL);
    },
    [previewURL],
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const body: API.TeamProfileRequest = { expected_revision: base.revision };
      if (changedName) body.name = trimmed;
      if (avatar) {
        const file = avatar.file;
        if (uploaded.current?.file !== file) {
          uploaded.current = {
            file,
            id: await uploadAvatarFile(file, signal),
          };
        }
        body.avatar_asset_id = uploaded.current.id;
      } else if (changedAvatar) {
        body.avatar_asset_id = null;
      }
      signal.throwIfAborted();
      const updated = await renameTeam({ id: team.id }, body, { signal });
      if (signal.aborted) return;
      if (changedAvatar) avatars.invalidatePrefix(avatarKey);
      onSaved(updated);
      toast.success("已保存。");
    } catch (cause) {
      if (signal.aborted) return;
      setError(authErrorMessage(cause));
      if (cause instanceof RequestError && cause.status === 409) {
        const current = await getTeam({ id: team.id }, { signal }).catch(
          () => undefined,
        );
        if (current && !signal.aborted) {
          setBase(current);
          setError(
            current.capabilities.includes("team:manage")
              ? "资料已更新，请核对后重试。"
              : "团队管理权限已变更，当前无法保存。",
          );
        }
      }
    } finally {
      request.current = null;
      if (!signal.aborted) setPending(false);
    }
  }

  return (
    <form className="grid gap-4" aria-busy={pending} onSubmit={submit}>
      <FieldGroup className="gap-4">
        <Field data-disabled={pending || undefined}>
          <FieldLabel htmlFor={nameID}>团队名称</FieldLabel>
          <Input
            id={nameID}
            value={value}
            required
            disabled={pending}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          data-disabled={pending || undefined}
          data-invalid={Boolean(avatarError) || undefined}
        >
          <FieldLabel htmlFor={avatarID}>团队头像</FieldLabel>
          <div className="flex items-center gap-3">
            {avatar ? (
              <Avatar className="size-12">
                <AvatarImage src={avatar.url} alt="待保存的团队头像" />
                <AvatarFallback>头像</AvatarFallback>
              </Avatar>
            ) : (
              <BoundAvatar
                assetID={avatar === null ? undefined : base.avatar_asset_id}
                cacheKey={avatarKey}
                label={trimmed}
                load={(signal) => teamAvatar({ id: team.id }, { signal })}
                size="compact"
              />
            )}
            <Input
              id={avatarID}
              ref={input}
              className="hidden"
              type="file"
              accept={AVATAR_FILE_ACCEPT}
              disabled={pending}
              aria-invalid={Boolean(avatarError) || undefined}
              aria-describedby={avatarError ? `${avatarID}-error` : undefined}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                event.currentTarget.value = "";
                const message = avatarFileError(file);
                setAvatarError(message);
                if (!message)
                  setAvatar({ file, url: URL.createObjectURL(file) });
              }}
            />
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              aria-invalid={Boolean(avatarError) || undefined}
              aria-describedby={avatarError ? `${avatarID}-error` : undefined}
              onClick={() => input.current?.click()}
            >
              <ImagePlus data-icon="inline-start" />
              {avatar || (avatar !== null && base.avatar_asset_id)
                ? "更换头像"
                : "上传头像"}
            </Button>
          </div>
          {(avatar !== undefined || avatarError || base.avatar_asset_id) && (
            <div className="flex">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => {
                  if (input.current) input.current.value = "";
                  setAvatar(
                    avatar !== undefined || avatarError ? undefined : null,
                  );
                  setAvatarError("");
                }}
              >
                {avatar !== undefined || avatarError
                  ? "撤销头像修改"
                  : "恢复默认"}
              </Button>
            </div>
          )}
          {avatarError && (
            <FieldError id={`${avatarID}-error`}>{avatarError}</FieldError>
          )}
        </Field>
      </FieldGroup>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onCancel}
        >
          取消
        </Button>
        <Button type="submit" disabled={pending || !canSave}>
          {pending ? "正在保存…" : "保存"}
        </Button>
      </DialogFooter>
    </form>
  );
}
