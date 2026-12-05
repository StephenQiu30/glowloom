"use client";

import { useId, useState, type Ref } from "react";
import { createTeamInvitation } from "@/api/identity";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { Button } from "@/components/ui/button";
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

export function TeamInvitationForm({
  teamID,
  emailRef,
  onAction,
}: {
  teamID: string;
  emailRef?: Ref<HTMLInputElement>;
  onAction: (action: ConfirmAction) => void;
}) {
  const formID = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  return (
    <form
      className="@container"
      onSubmit={(e) => {
        e.preventDefault();
        onAction({
          title: "邀请团队成员",
          effect:
            "请求成功表示邀请已创建并进入通知队列；邮件送达尚未确认。受邀者验证邮箱后需主动接受。",
          run: (_r, signal, requestID) =>
            createTeamInvitation(
              { id: teamID },
              { email: email.trim(), team_role: role },
              { signal, headers: { "Idempotency-Key": requestID } },
            ),
        });
      }}
    >
      <FieldGroup className="grid items-end gap-3 @2xl:grid-cols-[minmax(0,25rem)_10rem_6.25rem] @2xl:gap-5">
        <Field>
          <FieldLabel htmlFor={formID + "-email"}>受邀邮箱</FieldLabel>
          <Input
            className="h-10"
            ref={emailRef}
            id={formID + "-email"}
            type="email"
            placeholder="输入邮箱地址"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={formID + "-role"}>团队角色</FieldLabel>
          <Select
            value={role}
            onValueChange={(selectedValue) => setRole(selectedValue)}
          >
            <SelectTrigger
              id={formID + "-role"}
              aria-label="邀请团队角色"
              className="w-full data-[size=default]:h-10"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="member">普通成员</SelectItem>
                <SelectItem value="team_admin">团队管理员</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Button className="h-9">发送邀请</Button>
      </FieldGroup>
    </form>
  );
}
