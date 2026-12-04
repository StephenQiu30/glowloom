import { HeaderLinks } from "@/components/layout/header-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { AnnouncementEditing } from "@/components/notifications/announcement-editing";
export const metadata = { title: "编辑通知" };
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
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
      <AnnouncementEditing key={id} id={id} />
    </PageLayout>
  );
}
