"use client";
import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { Film } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardTitle } from "@/components/ui/card";

export type EpisodeTileData = {
  title: string;
  cover?: ReactNode;
  status: string;
  summary?: ReactNode;
  menu?: ReactNode;
  onOpen: () => void;
  disabled: boolean;
};

export type StoryboardEntry = {
  tile?: EpisodeTileData;
  create?: ReactNode;
};

export function EpisodeTile({
  title,
  cover,
  status,
  summary,
  menu,
  onOpen,
  disabled,
  children,
}: EpisodeTileData & { children: ReactNode }) {
  return (
    <Card size="sm" className="min-w-0 py-3">
      <CardContent className="flex min-w-0 gap-4 px-3">
        <Button
          className="relative h-31 w-24 shrink-0 overflow-hidden p-0"
          variant="secondary"
          aria-label={"打开" + title}
          disabled={disabled}
          onClick={onOpen}
        >
          {cover ?? <Film />}
        </Button>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-h-7 items-center justify-between gap-1">
            <Badge variant="secondary">{status}</Badge>
            {menu}
          </div>
          <CardTitle className="truncate" title={title}>
            {title}
          </CardTitle>
          {summary && (
            <Typeset variant="caption" className="leading-5">
              {summary}
            </Typeset>
          )}
          <div className="mt-auto flex flex-wrap justify-end gap-2 self-end">
            {children}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
