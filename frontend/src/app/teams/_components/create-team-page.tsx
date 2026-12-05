"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CreateTeamForm } from "@/components/teams/create-team-form";

export function CreateTeamPage() {
  const [pending, setPending] = useState(false);
  const router = useRouter();

  return (
    <div className="grid w-full max-w-lg gap-(--layout-gap)">
      <PageHeader title="创建团队" description="创建后，你将成为团队管理员。" />
      <CreateTeamForm
        pending={pending}
        setPending={setPending}
        onCreated={(id) => router.replace(`/teams/${encodeURIComponent(id)}`)}
      />
    </div>
  );
}
