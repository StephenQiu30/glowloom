"use client";
import { useState } from "react";
import { Share2 } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";
import useSWR from "swr";
import { getMyProfileShareLink } from "@/api/identity";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { QrCodeShareDialog } from "@/components/qr-code-share-dialog";
export function ProfileShare({ actorId }: { actorId: string }) {
  const [sharing, setSharing] = useState(false);
  const { data, error, mutate } = useSWR(
    sharing ? ["profile-share-link", actorId] : null,
    () => getMyProfileShareLink(),
    { shouldRetryOnError: false },
  );
  return (
    <QrCodeShareDialog
      open={sharing}
      onOpenChange={setSharing}
      url={data?.url}
      filename="织光个人名片"
      title="分享个人名片"
      description="访客可查看你的头像、昵称和简介。"
      fallback={
        error ? (
          <div role="alert" className="flex items-center justify-between gap-3">
            链接暂时无法生成
            <Button variant="outline" onClick={() => void mutate()}>
              重试
            </Button>
          </div>
        ) : (
          <Skeleton className="mx-auto size-48" aria-label="正在生成分享链接" />
        )
      }
    >
      <IconAction icon={Share2} label="分享个人名片" />
    </QrCodeShareDialog>
  );
}
