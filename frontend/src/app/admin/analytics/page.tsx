import { ScreenLoading } from "@/components/layout/route-loading";
import { Suspense } from "react";
import { DataCenter } from "./data-center";
export const metadata = { title: "数据中心 · 织光" };
export default function Page() {
  return (
    <Suspense fallback={<ScreenLoading screen="platform/analytics" />}>
      <DataCenter />
    </Suspense>
  );
}
