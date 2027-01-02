"use client";
import { QuoteReply } from "@/components/ui/assistant-ui/elements/quote-reply";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useEffectEvent, useState } from "react";
import useSWR, { SWRConfig } from "swr";
import {
  resolveProjectCitation,
  searchProjectKnowledge,
} from "@/api/projectKnowledge";
import { OptionSelect } from "@/components/ui/option-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import {
  citationPin,
  projectSource,
  sourceKinds,
  type ProjectSource,
} from "./project-citation";
import { SceneOccurrences } from "./scene-occurrences";
import type { StudioEpisodes } from "./studio-episodes";
import { ProjectKnowledgeSources } from "./project-knowledge-sources";

function Original({
  projectID,
  source,
  scriptEpisodes,
  onRead,
  onUse,
  onEpisode,
  onUnavailable,
}: {
  projectID: string;
  source: ProjectSource;
  scriptEpisodes?: StudioEpisodes;
  onRead: (id: string, excerpt?: string) => void;
  onEpisode: (s: ProjectSource) => void;
  onUnavailable?: () => void;
  onUse?: (s: ProjectSource) => void;
}) {
  const [result, setResult] = useState<API.ProjectEvidenceResult>();
  const [error, setError] = useState("");
  const unavailable = useEffectEvent(() => onUnavailable?.());
  useEffect(() => {
    const controller = new AbortController();
    void resolveProjectCitation({ pid: projectID }, citationPin(source), {
      signal: controller.signal,
    })
      .then((value) => {
        if (!controller.signal.aborted) {
          setResult(value);
          if (value.status === "changed" || value.status === "unavailable")
            unavailable();
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setError(readErrorMessage(cause));
          if (
            cause instanceof RequestError &&
            [403, 404].includes(cause.status)
          )
            unavailable();
        }
      });
    return () => controller.abort();
  }, [projectID, source]);
  if (error) return <Typeset role="alert">{error}</Typeset>;
  if (!result) return <Typeset role="status">正在核对来源…</Typeset>;
  const item = result.items?.[0],
    resolved = projectSource(item);
  if (
    result.status !== "ok" ||
    !item ||
    !resolved ||
    resolved.version !== source.version ||
    resolved.id !== source.id ||
    resolved.part !== source.part ||
    resolved.kind !== source.kind
  )
    return (
      <Typeset role="status">
        {result.status === "changed"
          ? "来源已换版，请重新搜索。"
          : "此版本已不可读取。"}
      </Typeset>
    );
  const episode =
    (resolved.kind === "episode" || resolved.kind === "episode_passage") &&
    scriptEpisodes?.episodes.find((ep) => ep.id === resolved.id);
  return (
    <article className="grid min-w-0 gap-3 wrap-anywhere">
      <Typeset as="h3" className="font-medium">
        {resolved.title}
      </Typeset>
      <Typeset variant="caption">
        {sourceKinds[source.kind]} · 修订 {item.revision} · 第 {source.part} 段
        {item.start != null &&
          item.end != null &&
          ` · ${item.position_unit === "millisecond" ? "毫秒" : "字符"} ${item.start}–${item.end}`}
        {item.draft && " · 草稿"}
      </Typeset>
      <QuoteReply className="whitespace-pre-wrap">{item.excerpt}</QuoteReply>
      <div className="flex min-w-0 flex-wrap gap-2">
        {episode && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              onRead(
                episode.id,
                resolved.kind === "episode_passage" ? item.excerpt : undefined,
              )
            }
          >
            定位到第 {episode.seq_no} 集正文
          </Button>
        )}
        {resolved.kind === "episode" && (
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() => onEpisode(resolved)}
          >
            查看本集原文
          </Button>
        )}
        {onUse && !!item.excerpt && (
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() => onUse(resolved)}
          >
            引用到本轮提问
          </Button>
        )}
      </div>
    </article>
  );
}

type Props = {
  onUnavailable?: () => void;
  projectID: string;
  initial?: ProjectSource;
  scriptEpisodes?: StudioEpisodes;
  writable: boolean;
  onClose: () => void;
  onUse?: (s: ProjectSource) => void;
};
const episodePageSize = 6;

function Knowledge({
  projectID,
  initial,
  scriptEpisodes,
  onClose,
  writable,
  onUse,
  onUnavailable,
}: Props) {
  const [source, setSource] = useState(initial);
  const [episode, setEpisode] = useState<ProjectSource>();
  const [text, setText] = useState(""),
    [kind, setKind] = useState("");
  const [query, setQuery] = useState<API.ProjectEvidenceQuery | null>(null);
  const [tab, setTab] = useState<"search" | "sources" | "scenes">("search");
  const search = useSWR(
    query && tab === "search" && !source
      ? (["knowledge-search", projectID, query] as const)
      : null,
    ([, pid, q]) => searchProjectKnowledge({ pid }, q),
  );
  const nextAfterPart = search.data?.next_after_part;
  if (source)
    return (
      <div className="grid gap-4">
        <Button
          size="sm"
          variant="ghost"
          className="justify-self-start"
          onClick={() => setSource(undefined)}
        >
          返回搜索
        </Button>
        <Original
          key={[source.kind, source.id, source.part, source.version].join("/")}
          projectID={projectID}
          source={source}
          scriptEpisodes={scriptEpisodes}
          onRead={(id, excerpt) => {
            if (!scriptEpisodes) return;
            onClose();
            scriptEpisodes.read(id, excerpt);
          }}
          onUse={onUse}
          onUnavailable={() => {
            setQuery(null);
            onUnavailable?.();
          }}
          onEpisode={(s) => {
            setEpisode(s);
            setSource(undefined);
            setKind("episode_passage");
            setText("");
            setQuery({
              episode_id: s.id,
              query: s.id,
              kinds: ["episode_passage"],
              limit: episodePageSize,
            });
          }}
        />
      </div>
    );
  return (
    <div className="grid gap-4">
      <div className="flex gap-2">
        {(["search", "sources", "scenes"] as const).map((v) => (
          <Button
            key={v}
            size="sm"
            variant={tab === v ? "secondary" : "ghost"}
            aria-pressed={tab === v}
            onClick={() => setTab(v)}
          >
            {v === "search"
              ? "搜索原文"
              : v === "scenes"
                ? "出场核对"
                : "项目资料"}
          </Button>
        ))}
      </div>
      {tab === "scenes" ? (
        <SceneOccurrences pid={projectID} writable={writable} />
      ) : tab === "sources" ? (
        <ProjectKnowledgeSources projectID={projectID} writable={writable} />
      ) : (
        <>
          {episode && (
            <div className="flex items-center gap-2 text-sm">
              {episode.title}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEpisode(undefined);
                  setKind("");
                  setQuery(null);
                }}
              >
                取消分集筛选
              </Button>
            </div>
          )}
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) {
                const q = {
                  query: text.trim(),
                  ...(episode ? { episode_id: episode.id } : {}),
                  ...(kind ? { kinds: [kind] } : {}),
                };
                if (JSON.stringify(q) === JSON.stringify(query))
                  void search.mutate();
                else setQuery(q);
              }
            }}
          >
            <Input
              className="min-w-32 flex-1"
              aria-label="搜索项目原文"
              placeholder="输入集名、角色、道具或原文"
              maxLength={160}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <OptionSelect
              label="来源类型"
              value={kind}
              onValueChange={setKind}
              options={[
                { value: "", label: "全部来源" },
                ...Object.entries(sourceKinds)
                  .filter(([value]) => value !== "shot_decision")
                  .map(([value, label]) => ({ value, label })),
              ]}
            />
            <Button disabled={!text.trim()}>搜索</Button>
          </form>
          {search.error ? (
            <Typeset role="alert">{readErrorMessage(search.error)}</Typeset>
          ) : search.isLoading ? (
            <Typeset role="status">正在搜索…</Typeset>
          ) : (
            search.data && (
              <>
                {search.data.script_index_pending && (
                  <Typeset role="status">
                    剧本正在索引，可先查看现有结果。
                  </Typeset>
                )}
                {search.data.status === "ambiguous" && (
                  <Typeset>有多个同名来源，请选择。</Typeset>
                )}
                {search.data.items?.length ? (
                  <ul className="grid gap-2">
                    {search.data.items.map((item) => {
                      const s = projectSource(item);
                      return (
                        s && (
                          <li key={[s.kind, s.id, s.part].join("/")}>
                            <Button
                              variant="ghost"
                              type="button"
                              className="block h-auto w-full p-2 text-left whitespace-normal"
                              onClick={() => setSource(s)}
                            >
                              {s.title}
                              <Typeset
                                as="span"
                                variant="caption"
                                className="ml-2"
                              >
                                {sourceKinds[s.kind]} · 第 {s.part} 段
                              </Typeset>
                              <Typeset
                                as="span"
                                variant="muted"
                                className="line-clamp-2 block"
                              >
                                {item.excerpt}
                              </Typeset>
                            </Button>
                          </li>
                        )
                      );
                    })}
                  </ul>
                ) : (
                  <Typeset role="status">当前项目没有匹配的原文。</Typeset>
                )}
                {query && (!!query.after_part || !!nextAfterPart) && (
                  <nav aria-label="分集原文分页" className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!query.after_part}
                      onClick={() =>
                        setQuery({
                          ...query,
                          after_part: Math.max(
                            0,
                            (query.after_part ?? 0) - episodePageSize,
                          ),
                        })
                      }
                    >
                      上一页
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!nextAfterPart}
                      onClick={() =>
                        setQuery({
                          ...query,
                          after_part: nextAfterPart,
                        })
                      }
                    >
                      下一页
                    </Button>
                  </nav>
                )}
              </>
            )
          )}
        </>
      )}
    </div>
  );
}

export function ProjectKnowledgeDialog(props: Props) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>项目知识库</DialogTitle>
        </DialogHeader>
        <SWRConfig value={{ provider: () => new Map() }}>
          <Knowledge {...props} />
        </SWRConfig>
      </DialogContent>
    </Dialog>
  );
}
