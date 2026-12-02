import { connection } from "next/server";
import { ToolsDirectory } from "./_components/tools-directory";

export const metadata = { title: "AI工具 · 织光" };

export default async function Page() {
  await connection();
  return <ToolsDirectory />;
}
