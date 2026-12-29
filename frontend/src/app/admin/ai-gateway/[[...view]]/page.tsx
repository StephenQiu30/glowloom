import { notFound } from "next/navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { AiServiceAdmin } from "@/components/ai-service/ai-service-admin";
import {
  gatewayView,
  gatewaySearch,
  type SearchValues,
} from "@/components/ai-service/gateway/navigation";

export const metadata = { title: "AI 网关 · 织光" };

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ view?: string[] }>;
  searchParams: Promise<SearchValues>;
}) {
  const entry = gatewayView((await params).view);
  if (!entry) notFound();
  const query = gatewaySearch(await searchParams);
  return (
    <PageLayout screen="ai-gateway">
      <AiServiceAdmin entry={entry} query={query} />
    </PageLayout>
  );
}
