import { AiServiceAdmin } from "@/components/ai-service/ai-service-admin";
import { PageLayout } from "@/components/layout/page-layout";

export const metadata = { title: "供应商与服务 · 织光" };

export default function Page() {
  return (
    <PageLayout screen="models">
      <AiServiceAdmin entry="suppliers" />
    </PageLayout>
  );
}
