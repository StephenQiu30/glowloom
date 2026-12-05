import { notFound } from "next/navigation";
import { isResourceUUID } from "@/components/layout/routes";
import { HeaderLinks } from "@/components/layout/header-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { AnnouncementAdministration } from "@/components/notifications/announcement-administration";
export const metadata = { title: "通知详情" };
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isResourceUUID(id)) notFound();
  return (
    <PageLayout screen="platform/notifications">
      <HeaderLinks
        label="通知管理导航"
        active=""
        links={[
          {
            id: "notifications",
            href: "/admin/notifications",
            label: "通知管理",
          },
        ]}
      />
      <AnnouncementAdministration key={id} id={id} />
    </PageLayout>
  );
}
