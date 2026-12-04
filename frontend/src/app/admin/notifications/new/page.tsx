import { HeaderLinks } from "@/components/layout/header-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { AnnouncementEditor } from "@/components/notifications/announcement-editor";
export const metadata = { title: "新建通知" };
export default function Page() {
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
      <AnnouncementEditor />
    </PageLayout>
  );
}
