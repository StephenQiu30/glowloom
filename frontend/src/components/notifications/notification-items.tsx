"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import Link from "next/link";
import { Users } from "lucide-react";
import { BrandMark } from "@/components/brand/brand";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemMedia,
  ItemGroup,
} from "@/components/ui/item";
import { notificationDate, type InboxNotification } from "./contracts";

export function NotificationItems({
  items,
  onSelect,
  onNavigate,
}: {
  items: InboxNotification[];
  onSelect?: (item: InboxNotification, target: HTMLButtonElement) => void;
  onNavigate?: () => void;
}) {
  const [now] = useState(Date.now);
  return (
    <ItemGroup aria-label="通知列表" className="flex min-w-0 flex-col gap-1">
      {items.map((item) => (
        <div role="listitem" key={item.id}>
          <Item asChild className="flex-nowrap items-start gap-3 text-left">
            {onSelect ? (
              <Button
                type="button"
                data-notification-id={item.id}
                variant="ghost"
                className="h-auto justify-start whitespace-normal"
                onClick={(event) => onSelect(item, event.currentTarget)}
              >
                <NotificationBody item={item} now={now} />
              </Button>
            ) : (
              <Link
                data-notification-id={item.id}
                href={`/notifications?notification=${item.id}`}
                onClick={onNavigate}
              >
                <NotificationBody item={item} now={now} />
              </Link>
            )}
          </Item>
        </div>
      ))}
    </ItemGroup>
  );
}
const relativeTime = new Intl.RelativeTimeFormat("zh-CN");

function relativeTimestamp(ageInMinutes: number, date: string): string {
  const hours = Math.floor(ageInMinutes / 60);
  const days = Math.floor(hours / 24);
  if (!date || ageInMinutes < 0 || days >= 30) return date;
  if (days >= 1) return relativeTime.format(-days, "day");
  if (hours >= 1) return relativeTime.format(-hours, "hour");
  if (ageInMinutes >= 1) return relativeTime.format(-ageInMinutes, "minute");
  return "刚刚";
}

function NotificationBody({
  item,
  now,
}: {
  item: InboxNotification;
  now: number;
}) {
  const ageInMinutes = Math.floor(
    (now - Date.parse(item.occurred_at)) / 60_000,
  );
  const date = Number.isFinite(ageInMinutes)
    ? notificationDate(item.occurred_at)
    : "";

  return (
    <>
      <ItemMedia
        variant="icon"
        aria-hidden="true"
        className="size-8 rounded-full bg-muted text-muted-foreground"
      >
        {item.category === "collaboration" ? <Users /> : <BrandMark />}
      </ItemMedia>
      <ItemContent className="min-w-0 gap-1">
        <div className="flex min-w-0 items-start gap-2">
          <ItemTitle className="min-w-0 flex-1">
            <Typeset as="span" className="line-clamp-2 wrap-anywhere">
              {item.title}
            </Typeset>
          </ItemTitle>
          {!item.read && (
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary">
              <span className="sr-only">未读</span>
            </span>
          )}
        </div>
        {item.body && (
          <ItemDescription className="wrap-anywhere">
            {item.body}
          </ItemDescription>
        )}
        <Typeset variant="caption">
          <time dateTime={item.occurred_at} title={date}>
            {relativeTimestamp(ageInMinutes, date)}
          </time>
          {item.status === "expired"
            ? " · 已结束"
            : item.status === "disabled"
              ? " · 已下线"
              : ""}
        </Typeset>
      </ItemContent>
    </>
  );
}
