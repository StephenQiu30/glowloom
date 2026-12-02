import { Suspense } from "react";
import { DataCenter } from "../data-center";
export const metadata = { title: "数据目录 · 数据管理中心 · 织光" };
export default function Page() {
  return (
    <Suspense fallback={<p role="status">正在加载数据中心…</p>}>
      <DataCenter view="catalog" />
    </Suspense>
  );
}
