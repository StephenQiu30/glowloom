"use client";

import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Typeset } from "@/components/ui/typeset";
import { safeHref } from "../utils/href";
import { collapsePanel } from "./surfaces";

// Standalone Sources, list layout. Only the host resolves citation IDs.
type Source = { id: string; host: string; title: string; url: string };

export function Sources({ sources }: { sources: readonly Source[] }) {
  if (!sources.length) return null;
  return (
    <Collapsible data-slot="sources" className="min-w-0">
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-xs text-muted-foreground [&[data-state=open]>svg]:rotate-180"
        >
          网页来源 · {sources.length}
          <ChevronDownIcon aria-hidden data-icon="inline-end" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className={collapsePanel}>
        <ul className="flex flex-col pt-2">
          {sources.map(({ id, host, title, url }) => (
            <li key={id}>
              <a
                href={safeHref(url)}
                rel="noopener noreferrer"
                target="_blank"
                className="flex min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-1.5 hover:bg-muted"
              >
                <Typeset
                  as="span"
                  variant="body"
                  className="min-w-0 flex-1 truncate"
                >
                  [{id}] {title || host}
                </Typeset>
                {title && (
                  <Typeset
                    as="span"
                    variant="caption"
                    className="max-w-[40%] truncate"
                  >
                    {host}
                  </Typeset>
                )}
              </a>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
