import {
  gatewaySearch,
  type SearchValues,
} from "@/components/ai-service/gateway/navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { AiServiceAdmin } from "@/components/ai-service/ai-service-admin";

export const metadata = { title: "请求记录 · 织光" };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<SearchValues>;
}) {
  return (
    <PageLayout screen="models">
      <AiServiceAdmin
        entry="requests"
        query={gatewaySearch(await searchParams)}
      />
    </PageLayout>
  );
}
