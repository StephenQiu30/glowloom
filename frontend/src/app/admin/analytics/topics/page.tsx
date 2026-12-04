import { redirect } from "next/navigation";
/** 业务专题已并入全景概览与任务执行，保留旧地址的跳转。 */
export default function Page() {
  redirect("/admin/analytics");
}
