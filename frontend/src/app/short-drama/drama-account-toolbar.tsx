"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getCreationScope } from "@/lib/request";
import { useSpace } from "@/components/spaces/space-context";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Check, Layers, Keyboard, Crown, Store } from "lucide-react";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { WorkspaceAccountControls } from "@/components/account/workspace-account-controls";
import { Button } from "@/components/ui/button";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import styles from "./project-workspace.module.css";

export function DramaAccountToolbar({
  settings,
  scopeID,
  compact,
  locked,
}: {
  settings?: ReactNode;
  scopeID: string;
  compact: boolean;
  locked: boolean;
}) {
  const login = useLoginDialog();
  const actions = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const space = useSpace();
  const [accountDialog, setAccountDialog] = useState<
    "spaces" | "shortcuts" | null
  >(null);
  return (
    <>
      <Toolbar
        ref={actions}
        role="group"
        density="navigation"
        className={styles.accountToolbar}
        aria-label="项目账号操作"
      >
        {settings}{" "}
        {!compact && (
          <ToolbarGroup separated aria-label="积分和会员">
            {[
              {
                href: "/billing/recharge",
                label: "积分超市",
                icon: Store,
              },
              {
                href: "/billing/membership",
                label: "会员中心",
                icon: Crown,
              },
            ].map(({ href, label, icon: Icon }) => (
              <Button
                key={href}
                asChild={!locked}
                disabled={locked}
                variant="ghost"
                size="sm"
                data-size="toolbar"
              >
                {locked ? (
                  <>
                    <Icon />
                    {label}
                  </>
                ) : (
                  <Link href={href}>
                    <Icon />
                    {label}
                  </Link>
                )}
              </Button>
            ))}
          </ToolbarGroup>
        )}
        <ToolbarGroup separated aria-label="通知与账号">
          <WorkspaceAccountControls
            scopeID={scopeID}
            compact={compact}
            canNavigate={!locked}
            onHome={login}
            menuItems={
              <>
                <DropdownMenuItem
                  disabled={locked || !space.selected}
                  onSelect={() => setAccountDialog("spaces")}
                >
                  <Layers />
                  切换空间
                </DropdownMenuItem>
                {compact &&
                  (locked ? (
                    <DropdownMenuItem disabled>
                      <Store />
                      积分超市
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem asChild>
                      <Link href="/billing/recharge">
                        <Store />
                        积分超市
                      </Link>
                    </DropdownMenuItem>
                  ))}
                {locked ? (
                  <DropdownMenuItem disabled>
                    <Crown />
                    会员中心
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem asChild>
                    <Link href="/billing/membership">
                      <Crown />
                      会员中心
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => setAccountDialog("shortcuts")}
                >
                  <Keyboard />
                  快捷键
                </DropdownMenuItem>
              </>
            }
          />
        </ToolbarGroup>
      </Toolbar>
      <Dialog
        open={accountDialog !== null}
        onOpenChange={(v) => {
          if (!v) setAccountDialog(null);
        }}
      >
        <DialogContent
          className="sm:max-w-sm"
          onCloseAutoFocus={(event) => {
            const trigger = actions.current?.querySelector<HTMLButtonElement>(
              '[aria-label="账号菜单"]',
            );
            if (trigger) {
              event.preventDefault();
              trigger.focus();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {accountDialog === "spaces" ? "切换空间" : "快捷键"}
            </DialogTitle>
          </DialogHeader>
          {accountDialog === "spaces" ? (
            <div className="grid gap-1">
              {space.spaces.map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  className="justify-start"
                  disabled={locked || space.pending}
                  onClick={async () => {
                    if (item.id === space.selected?.id) {
                      setAccountDialog(null);
                      return;
                    }
                    await space.select(item.id);
                    if (getCreationScope() === item.id)
                      router.replace("/short-drama");
                  }}
                >
                  <Typeset
                    as="span"
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    {item.name}
                    {!item.writable && "（只读）"}
                  </Typeset>
                  {item.id === space.selected?.id && (
                    <Check aria-label="当前空间" />
                  )}
                </Button>
              ))}
            </div>
          ) : (
            <dl className="grid gap-3 text-sm">
              {[
                ["在助手中选择技能", "/"],
                ["在助手中引用素材", "@"],
                ["调整分隔条宽度", "← / →"],
                ["关闭当前菜单或弹窗", "Esc"],
              ].map(([label, key]) => (
                <div key={key} className="flex items-center justify-between">
                  <dt>{label}</dt>
                  <dd>
                    <Kbd>{key}</Kbd>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
