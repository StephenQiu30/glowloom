"use client";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ChevronRight, LockKeyhole } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { getScriptVersionSourceText } from "@/api/script";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { RequestError } from "@/lib/request";
import styles from "./project-workspace.module.css";

type ConfirmedEpisode = API.Episode & { id: string };
const maxScalarRead = 65_536;

export function ScriptEpisodeReader({
  lockedIDs = [],
  episodes,
  owner,
  projectID,
  version,
}: {
  lockedIDs?: string[];
  episodes: ConfirmedEpisode[];
  owner: string;
  projectID: string;
  version: string;
}) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const anyOpen = episodes.some((e) => !collapsed.includes(e.id));
  return (
    <div className="grid gap-3">
      <h3>
        <Button
          variant="ghost"
          aria-expanded={anyOpen}
          aria-label={`${anyOpen ? "收起" : "展开"}全部 共 ${episodes.length} 集`}
          onClick={() => setCollapsed(anyOpen ? episodes.map((e) => e.id) : [])}
        >
          <ChevronRight
            data-icon="inline-start"
            className={anyOpen ? "rotate-90" : undefined}
          />
          共 {episodes.length} 集
        </Button>
      </h3>
      {episodes.map((episode, index) => (
        <Collapsible
          key={episode.id}
          open={!collapsed.includes(episode.id)}
          onOpenChange={(open) =>
            setCollapsed((ids) =>
              open
                ? ids.filter((id) => id !== episode.id)
                : [...ids, episode.id],
            )
          }
        >
          <h4 className="flex min-w-0 items-center">
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                className="group max-w-full justify-start"
              >
                <ChevronRight
                  data-icon="inline-start"
                  className="group-data-[state=open]:rotate-90"
                />
                <span aria-hidden="true">{index + 1}.</span>
                <span className="truncate">
                  {episode.title || `第 ${episode.seq_no ?? index + 1} 集`}
                </span>
              </Button>
            </CollapsibleTrigger>
            {lockedIDs.includes(episode.id) && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="资产已拆解，本集剧本不可修改"
                  >
                    <LockKeyhole />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>资产已拆解，本集剧本不可修改</TooltipContent>
              </Tooltip>
            )}
          </h4>
          <CollapsibleContent className="px-8 py-2">
            <EpisodeBody
              episode={episode}
              scope={[owner, projectID, version]}
            />
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  );
}

function EpisodeBody({
  episode,
  scope,
}: {
  episode: ConfirmedEpisode;
  scope: [owner: string, projectID: string, version: string];
}) {
  const [, projectID, version] = scope;
  const { span_start: start, span_end: end } = episode;
  const text = useSWR(
    [...scope, "script-version-text", start, end],
    async () => {
      if (
        start === undefined ||
        end === undefined ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start
      ) {
        throw new RequestError("invalid_receipt");
      }
      const parts: string[] = [];
      for (let from = start; from < end; from += maxScalarRead) {
        const to = Math.min(from + maxScalarRead, end);
        const result = await getScriptVersionSourceText({
          pid: projectID,
          vid: version,
          from,
          to,
        });
        if (
          result.script_version_id !== version ||
          result.span_start !== from ||
          result.span_end !== to ||
          typeof result.text !== "string"
        ) {
          throw new RequestError("invalid_receipt");
        }
        parts.push(result.text);
      }
      return parts.join("");
    },
    { shouldRetryOnError: false },
  );

  if (text.error) {
    return (
      <div className="flex items-center gap-2">
        <p role="alert">无法读取本集正文</p>
        <Button size="sm" variant="ghost" onClick={() => void text.mutate()}>
          重试
        </Button>
      </div>
    );
  }
  if (text.data === undefined) return <p role="status">正在读取本集正文…</p>;
  const firstBreak = text.data.indexOf("\n");
  const body =
    firstBreak >= 0 &&
    text.data.slice(0, firstBreak).trim() === episode.title?.trim()
      ? text.data.slice(firstBreak + 1).trimStart()
      : text.data;
  return <p className={styles.prose}>{body || "本集暂无正文。"}</p>;
}
