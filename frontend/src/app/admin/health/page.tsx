import { SessionGate } from "@/components/auth/session";
import { LogCenter } from "@/app/admin/logs/log-center";
export const metadata = { title: "日志与诊断 · 织光" };
export default function Page() {
  return (
    <SessionGate admin>
      <LogCenter initial={{}} initialTab="diagnostics" />
    </SessionGate>
  );
}
