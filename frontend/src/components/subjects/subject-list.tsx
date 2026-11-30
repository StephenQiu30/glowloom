"use client";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { useLayoutEffect, useRef, useState } from "react";
import { Plus, Search, UserRound, MapPin, Box } from "lucide-react";
import { AppButton as Button } from "@/components/shared-ui/button";
import {
  DataPagination,
  type PageSize,
} from "@/components/media/data-pagination";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@/components/ui/input-group";
import {
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { AppCard as Card } from "@/components/shared-ui/card";
import { Badge } from "@/components/ui/badge";
import { AppSkeleton as Skeleton } from "@/components/shared-ui/skeleton";

import { ProjectMediaPreview } from "@/components/media/project-media";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { kinds, subjectImage, subjectText, type Subject } from "./contracts";
import { readProjectSubjectPage } from "./project-subject-page";
import { SubjectEditor } from "./subject-editor";
import { SubjectDetail } from "./subject-detail";
export function SubjectList({
  projectID,
  kind = "character",
}: {
  projectID: string;
  kind?: API.Kind;
}) {
  const { context, current } = useRequestContextOwner();
  const [items, setItems] = useState<Subject[]>([]),
    [cursor, setCursor] = useState<string | undefined>(),
    [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [retry, setRetry] = useState(0),
    [create, setCreate] = useState(false),
    [selected, setSelected] = useState<Subject | null>(null),
    [deleted, setDeleted] = useState(false);
  const pageRequest = useRef<AbortController | null>(null);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([
    undefined,
  ]);
  const pageCursor = cursorHistory.at(-1);
  useLayoutEffect(() => {
    if (!context.isCurrent()) return;
    const controller = new AbortController();
    pageRequest.current = controller;
    const { signal, isCurrent } = context.withSignal(controller.signal);
    void readProjectSubjectPage(
      { pid: projectID, kind, deleted, limit: pageSize, cursor: pageCursor },
      signal,
    )
      .then((p) => {
        if (isCurrent()) {
          setItems(p.items);
          setCursor(p.cursor);
          setError("");
        }
      })
      .catch((e) => {
        if (isCurrent()) setError(readErrorMessage(e));
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
    return () => {
      controller.abort();
      pageRequest.current = null;
    };
  }, [context, projectID, kind, deleted, pageSize, pageCursor, retry]);
  function change(s: Subject) {
    setItems((v) =>
      [s, ...v.filter((i) => i.head.id !== s.head.id)].slice(0, pageSize),
    );
    setCursorHistory([undefined]);
    setLoading(true);
    setRetry((n) => n + 1);
  }
  if (!current) return null;
  const shown = items.filter(
    (s) =>
      !!s.head.deleted === deleted &&
      subjectText(s).name?.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const Icon =
    kind === "character" ? UserRound : kind === "location" ? MapPin : Box;
  return (
    <>
      <div className="subject-toolbar">
        <InputGroup className="subject-search">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="搜索主体"
            placeholder="搜索本页主体"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={100}
          />
        </InputGroup>
        <div className="toolbar-filter-group">
          <Button
            variant={deleted ? "outline" : "secondary"}
            disabled={!deleted}
            onClick={() => {
              pageRequest.current?.abort();
              setLoading(true);
              setItems([]);
              setCursor(undefined);
              setCursorHistory([undefined]);
              setDeleted(false);
            }}
          >
            可用主体
          </Button>
          <Button
            variant={deleted ? "secondary" : "outline"}
            disabled={deleted}
            onClick={() => {
              pageRequest.current?.abort();
              setLoading(true);
              setItems([]);
              setCursor(undefined);
              setCursorHistory([undefined]);
              setDeleted(true);
            }}
          >
            已删除
          </Button>
        </div>
        <Button className="ml-auto" onClick={() => setCreate(true)}>
          <Plus />
          创建{kinds[kind]}
        </Button>
      </div>
      {error && (
        <ContentState
          state="error"
          title="暂时无法读取主体"
          description={error}
          actions={
            <Button
              disabled={loading}
              onClick={() => {
                setError("");
                setLoading(true);
                setRetry((n) => n + 1);
              }}
            >
              重试读取
            </Button>
          }
        />
      )}
      {loading && items.length === 0 ? (
        <div className="subject-grid" aria-label="正在读取主体">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton className="subject-skeleton" key={n} />
          ))}
        </div>
      ) : shown.length === 0 && !error ? (
        <ContentState
          icon={Icon}
          title={
            query
              ? "没有匹配的主体"
              : deleted
                ? "没有已删除的主体"
                : "还没有" + kinds[kind] + "主体"
          }
          description={
            query
              ? "换个关键词，或翻页查看其他主体。"
              : deleted
                ? undefined
                : "添加参考与描述，在创作中保持一致。"
          }
          actions={
            !query && !deleted ? (
              <Button variant="secondary" onClick={() => setCreate(true)}>
                创建第一个{kinds[kind]}
              </Button>
            ) : undefined
          }
        />
      ) : error && shown.length === 0 ? null : (
        <div className="subject-grid">
          {!deleted && !query && (
            <Button
              variant="tile"
              className="subject-create"
              onClick={() => setCreate(true)}
            >
              <Plus />
              <span>新建主体</span>
              <small>添加主图、名称与描述</small>
            </Button>
          )}
          {shown.map((s) => {
            const image = subjectImage(s);
            return (
              <Button
                variant="ghost"
                className="subject-card h-auto p-0 whitespace-normal"
                key={s.head.id}
                onClick={() => setSelected(s)}
              >
                <Card variant="media" className="w-full">
                  <CardContent>
                    <div className="subject-card-image">
                      {image ? (
                        <ProjectMediaPreview projectID={projectID} id={image} />
                      ) : (
                        <Icon size={48} strokeWidth={1} />
                      )}
                      <Badge variant="secondary" className="subject-status">
                        {s.head.deleted
                          ? "已删除"
                          : s.head.confirmed_version_id === s.current.id
                            ? "已确认"
                            : "草稿"}
                      </Badge>
                    </div>
                  </CardContent>
                  <CardHeader>
                    <CardTitle>{subjectText(s).name}</CardTitle>
                    <CardDescription className="truncate">
                      {subjectText(s).description || "添加描述，让创作更一致"}
                    </CardDescription>
                  </CardHeader>
                </Card>
              </Button>
            );
          })}
        </div>
      )}
      {(!loading || items.length > 0 || error) && (
        <DataPagination
          label="主体分页"
          page={cursorHistory.length}
          pageSize={pageSize}
          total={
            !loading &&
            !error &&
            items.length === 0 &&
            cursorHistory.length === 1 &&
            !cursor
              ? 0
              : undefined
          }
          hasNext={!!cursor}
          disabled={loading}
          onPageChange={(target) => {
            pageRequest.current?.abort();
            if (target < cursorHistory.length)
              setCursorHistory((history) => history.slice(0, -1));
            else if (cursor)
              setCursorHistory((history) => [...history, cursor]);
            setLoading(true);
            setItems([]);
            setError("");
          }}
          onPageSizeChange={(size) => {
            pageRequest.current?.abort();
            setPageSize(size);
            setCursorHistory([undefined]);
            setItems([]);
            setCursor(undefined);
            setError("");
            setLoading(true);
          }}
        />
      )}
      {deleted && (
        <p className="flow-notice">
          已删除主体仍保留版本记录，恢复后可继续编辑与引用。
        </p>
      )}
      {create && (
        <SubjectEditor
          projectID={projectID}
          kind={kind}
          onClose={() => setCreate(false)}
          onSaved={(s) => {
            change(s);
            setCreate(false);
            setSelected(s);
          }}
        />
      )}
      {selected && (
        <SubjectDetail
          subject={selected}
          onClose={() => setSelected(null)}
          onChanged={(s) => {
            change(s);
            if (!!s.head.deleted !== deleted) {
              setSelected(null);
              if (!s.head.deleted) {
                setDeleted(false);
                setLoading(true);
                setItems([]);
                setCursor(undefined);
                setCursorHistory([undefined]);
              }
            }
          }}
        />
      )}
    </>
  );
}
