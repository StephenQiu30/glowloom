import { Typeset } from "@/components/ui/typeset";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { getSharedProfile } from "@/api/identity";
import { RequestError } from "@/lib/request";
import { getBackendOrigin } from "@/server/backend-origin";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "个人名片 · 织光",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function Page({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{64}$/.test(token)) notFound();
  const profile = await getSharedProfile(
    { token },
    { baseURL: getBackendOrigin(), sessionRecovery: "never" },
  ).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  return (
    <main className="public-page mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-5 px-5 py-10">
      <Card aria-label="个人名片">
        <CardHeader className="justify-items-center gap-4 text-center">
          <Avatar className="size-18">
            <AvatarImage
              src={profile.avatar_url}
              alt={profile.display_name}
              referrerPolicy="no-referrer"
            />
            <AvatarFallback>
              {Array.from(profile.display_name.trim())[0] || "织"}
            </AvatarFallback>
          </Avatar>
          <CardTitle>
            <Typeset as="h1" className="wrap-anywhere">
              {profile.display_name}
            </Typeset>
          </CardTitle>
        </CardHeader>
        {profile.bio && (
          <CardContent className="text-center text-sm wrap-anywhere whitespace-pre-wrap">
            {profile.bio}
          </CardContent>
        )}
      </Card>
      <Button asChild variant="link">
        <Link href="/">织光 Glowloom</Link>
      </Button>
    </main>
  );
}
