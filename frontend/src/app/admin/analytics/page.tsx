import { ScreenLoading } from "@/components/layout/route-loading";
import { Suspense } from "react";
import { DataCenter } from "./data-center";
export const metadata = { title: "全景概览 · 数据分析中心 · 织光" };
export default function Page() {
  return (
    <Suspense fallback={<ScreenLoading screen="platform/analytics" />}>
      <DataCenter view="overview" />
    </Suspense>
  );
}
