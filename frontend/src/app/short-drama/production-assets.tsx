"use client";

import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import styles from "./project-workspace.module.css";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ListPagination } from "@/components/layout/list-pagination";
import type { PageSize } from "@/lib/pagination";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ContentState } from "@/components/layout/content-state";
import { Item, ItemGroup, ItemTitle } from "@/components/ui/item";

import { AudioLines, FileText, Plus, Search } from "lucide-react";
import { useEffect, useId, useState } from "react";
import useSWR from "swr";
import {
  confirmBibleEntry,
  createBibleEntry,
  listBibleEntries,
} from "@/api/bible";
import { listMediaAssets } from "@/api/media";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { UploadDialog } from "@/components/media/upload-dialog";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Badge } from "@/components/ui/badge";
import { useScriptWrite } from "./use-script-write";
import { Button } from "@/components/ui/button";
import { PageBar } from "@/components/layout/page-toolbar";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

const kinds = [
  { id: "character", label: "角色" },
  { id: "location", label: "场景" },
  { id: "prop", label: "道具" },
] as const;
type Kind = (typeof kinds)[number]["id"];
export type ProductionAssetTab = Kind | "media";

export function ProductionAssets({
  onScript,
  onEpisodes,
  active,
  tab,
  onTabChange,
  projectID,
  owner,
  writable,
  onLock,
}: {
  onScript: () => void;
  onEpisodes: () => void;
  active: boolean;
  tab: ProductionAssetTab;
  onTabChange: (tab: ProductionAssetTab) => void;
  projectID: string;
  owner: string;
  writable: boolean;
  onLock: (locked: boolean) => void;
}) {
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("video");
  const [upload, setUpload] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [creating, setCreating] = useState<Kind>();
  const assetButtonID = useId();
  const createButtonID = useId();
  const [drafts, setDrafts] = useState<
    Partial<Record<Kind, { name: string; description: string }>>
  >({});
  const draft = tab === "media" ? undefined : drafts[tab];
  const { name = "", description = "" } = draft ?? {};
  function editDraft(
    kind: Kind,
    change: { name?: string; description?: string },
  ) {
    setDrafts((current) => ({
      ...current,
      [kind]: { name: "", description: "", ...current[kind], ...change },
    }));
  }
  const write = useScriptWrite();
  useEffect(() => {
    onLock(write.locked);
    return () => onLock(false);
  }, [onLock, write.locked]);
  const media = useSWR(
    active ? [owner, projectID, "library-media"] : null,
    async () => {
      const items: API.AssetSummary[] = [];
      let cursor: string | undefined;
      do {
        const page = await listMediaAssets({
          pid: projectID,
          limit: 200,
          cursor,
        });
        items.push(
          ...(page.items ?? []).filter(
            (item) => item.project_id === projectID && isProjectID(item.id),
          ),
        );
        cursor = page.next_cursor;
      } while (cursor);
      return items;
    },
  );
  function useEntries(kind: Kind) {
    return useSWR(
      active ? [owner, projectID, "production-assets", kind] : null,
      () => listBibleEntries({ pid: projectID, kind, limit: 200 }),
    );
  }
  const groups = {
    character: useEntries("character"),
    location: useEntries("location"),
    prop: useEntries("prop"),
  };
  const entities = groups[tab === "media" ? "character" : tab];
  const formats = [
    ["image", "图片"],
    ["video", "视频"],
    ["audio", "音频"],
    ["all", "全部素材"],
  ];
  const matching = (media.data ?? []).filter(
    (item) =>
      (filter === "all" || item.kind === filter) &&
      (item.file_name ?? "").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const visible = matching.slice((page - 1) * pageSize, page * pageSize);
  function create(kind: Kind) {
    if (!name.trim() || !writable || write.locked) return;
    const key = crypto.randomUUID();
    const body = {
      expected_revision: 0,
      [kind]: { name: name.trim(), description: description.trim() },
    };
    void write.submit(async ({ signal }) => {
      const receipt = await createBibleEntry({ pid: projectID, kind }, body, {
        signal,
        headers: { "Idempotency-Key": key },
      });
      if (!isProjectID(receipt.entry_id) || receipt.kind !== kind)
        throw new RequestError("invalid_receipt");
      if (signal.aborted) return;
      editDraft(kind, { name: "", description: "" });
      setCreating(undefined);
      void entities.mutate();
    });
  }

  const writeFeedback = write.error && (
    <Alert role="alert">
      <AlertDescription>
        {write.error}
        {write.unknown && (
          <Button disabled={write.pending} onClick={() => void write.submit()}>
            重试原操作
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );

  return (
    <section className={styles.surface}>
      <header className={styles.documentHeading}>
        <h2>资产库</h2>
      </header>
      <Tabs
        value={tab === "media" ? filter : tab}
        onValueChange={(value) => {
          if (write.locked) return;
          setPage(1);
          setQuery("");
          setPreview(undefined);
          if (kinds.some((k) => k.id === value)) onTabChange(value as Kind);
          else {
            setFilter(value);
            onTabChange("media");
          }
        }}
      >
        <PageBar
          inline
          label="资产操作"
          filters={
            <div className="flex min-w-0 items-center gap-2">
              {tab === "media" && (
                <InputGroup className="w-40 shrink-0">
                  <InputGroupInput
                    type="search"
                    placeholder="搜索素材"
                    aria-label="搜索素材"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setPage(1);
                    }}
                  />
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                </InputGroup>
              )}
              <OverflowNavigation label="制作资产分类">
                <TabsList variant="pill" aria-label="制作资产分类">
                  {kinds.map(({ id, label }) => (
                    <TabsTrigger key={id} value={id} disabled={write.locked}>
                      {label}
                    </TabsTrigger>
                  ))}
                  {formats.map(([key, title]) => (
                    <TabsTrigger key={key} value={key} disabled={write.locked}>
                      {title}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </OverflowNavigation>
            </div>
          }
        >
          {writable &&
            (tab === "media" ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setUpload(true)}
              >
                <Plus data-icon="inline-start" />
                上传素材
              </Button>
            ) : (
              <Button
                id={createButtonID}
                variant="secondary"
                size="sm"
                disabled={write.locked}
                onClick={() => setCreating(tab)}
              >
                <Plus data-icon="inline-start" />
                新建{kinds.find((kind) => kind.id === tab)?.label}
              </Button>
            ))}
        </PageBar>
        <TabsContent value={filter}>
          {media.error && (
            <Alert role="alert">
              <AlertDescription>
                无法读取项目素材。{" "}
                <Button onClick={() => void media.mutate()}>重试</Button>
              </AlertDescription>
            </Alert>
          )}
          {media.isLoading && (
            <ContentState
              state="loading"
              title="正在读取项目素材"
              loadingLayout="grid"
            />
          )}
          {media.data && !matching.length && (
            <ContentState title={query ? "暂无匹配素材" : "暂无项目素材"} />
          )}
          <div className={styles.mediaGrid}>
            {visible.map((asset) => {
              const id = asset.id;
              if (!isProjectID(id) || asset.project_id !== projectID)
                return null;
              const kind = asset.kind;
              const label =
                kind === "video"
                  ? "视频"
                  : kind === "image"
                    ? "图片"
                    : kind === "audio"
                      ? "音频"
                      : "文件";
              const name =
                asset.file_name?.trim() || `${label} · ${id.slice(0, 8)}`;
              const playable = label !== "文件";
              return (
                <div key={id} className="min-w-0">
                  <HoverCard openDelay={250} closeDelay={100}>
                    <HoverCardTrigger asChild>
                      <Button
                        variant="ghost"
                        type="button"
                        className={styles.mediaTile}
                        id={assetButtonID + id}
                        aria-label={`预览 ${name}`}
                        disabled={!playable}
                        onClick={() => setPreview(id)}
                      >
                        <span className={styles.mediaCover}>
                          {kind === "audio" ? (
                            <AudioLines aria-hidden />
                          ) : active && tab === "media" && playable ? (
                            <ProjectMediaPreview
                              projectID={projectID}
                              id={id}
                              kind={kind}
                              revision={asset.revision}
                              compact
                              interactive={false}
                            />
                          ) : (
                            <FileText aria-hidden />
                          )}
                          {!!asset.duration_ms && (
                            <span className={styles.duration}>
                              {String(
                                Math.floor(asset.duration_ms / 60000),
                              ).padStart(2, "0")}
                              :
                              {String(
                                Math.floor(asset.duration_ms / 1000) % 60,
                              ).padStart(2, "0")}
                            </span>
                          )}
                        </span>
                        <span className="truncate px-3">{name}</span>
                      </Button>
                    </HoverCardTrigger>
                    {active && playable && (
                      <HoverCardContent className="w-64 p-2" sideOffset={8}>
                        <div className="aspect-video overflow-hidden rounded-lg bg-muted">
                          <ProjectMediaPreview
                            projectID={projectID}
                            id={id}
                            kind={kind}
                            revision={asset.revision}
                            compact
                            interactive={false}
                          />
                        </div>
                        <p className="truncate text-sm">{name}</p>
                      </HoverCardContent>
                    )}
                  </HoverCard>
                  {preview === id && (
                    <Dialog
                      open
                      onOpenChange={(open) => {
                        if (!open) setPreview(undefined);
                      }}
                    >
                      <DialogContent
                        className="sm:max-w-3xl"
                        aria-describedby={undefined}
                        onCloseAutoFocus={(event) => {
                          event.preventDefault();
                          document.getElementById(assetButtonID + id)?.focus();
                        }}
                      >
                        <DialogTitle className="truncate pr-8">
                          {name}
                        </DialogTitle>
                        <div className="aspect-video max-h-[70dvh]">
                          <ProjectMediaPreview
                            projectID={projectID}
                            id={id}
                            kind={kind}
                            large
                          />
                        </div>
                      </DialogContent>
                    </Dialog>
                  )}
                </div>
              );
            })}
          </div>
          {matching.length > pageSize && (
            <ListPagination
              mode="cursor"
              label="项目素材分页"
              current={page}
              pageSize={pageSize}
              hasNextPage={page * pageSize < matching.length}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          )}
        </TabsContent>
        {kinds.map(({ id, label }) => (
          <TabsContent key={id} value={id}>
            {writable && creating === id && (
              <Dialog
                open
                onOpenChange={(open) => {
                  if (!open && !write.locked) setCreating(undefined);
                }}
              >
                <DialogContent
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    document.getElementById(createButtonID)?.focus();
                  }}
                >
                  <DialogTitle>新建{label}</DialogTitle>
                  <DialogDescription className="sr-only">
                    填写名称和外观设定。
                  </DialogDescription>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      create(id);
                    }}
                  >
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor={`asset-name-${id}`}>
                          {label}名称
                        </FieldLabel>
                        <Input
                          id={`asset-name-${id}`}
                          maxLength={80}
                          value={name}
                          disabled={write.locked}
                          onChange={(event) =>
                            editDraft(id, { name: event.target.value })
                          }
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`asset-description-${id}`}>
                          外观设定
                        </FieldLabel>
                        <Input
                          id={`asset-description-${id}`}
                          value={description}
                          onChange={(e) =>
                            editDraft(id, { description: e.target.value })
                          }
                          disabled={write.locked}
                        />
                      </Field>
                      <Button
                        className="justify-self-end"
                        disabled={write.locked || !name.trim()}
                      >
                        新建{label}
                      </Button>
                    </FieldGroup>
                  </form>
                  {writeFeedback}
                </DialogContent>
              </Dialog>
            )}
            {entities.isLoading && (
              <ContentState
                state="loading"
                title={`正在读取${label}`}
                loadingLayout="list"
              />
            )}
            {entities.error && (
              <Alert role="alert">
                <AlertDescription>
                  无法读取{label}。{" "}
                  <Button onClick={() => void entities.mutate()}>重试</Button>
                </AlertDescription>
              </Alert>
            )}
            {entities.data && !entities.data.entries?.length && (
              <ContentState title={`暂无${label}`} />
            )}
            {entities.data?.entries?.length ? (
              <ItemGroup aria-label={label}>
                {entities.data.entries.map((entry, index) => (
                  <Item
                    key={entry.head?.id ?? index}
                    role="listitem"
                    variant="muted"
                  >
                    <ItemTitle>{entry.name}</ItemTitle>
                    {entry.head?.confirmed_version_id ===
                    entry.head?.current_version_id ? (
                      <Badge variant="secondary">已确认</Badge>
                    ) : (
                      writable &&
                      entry.head?.id && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={write.locked}
                          onClick={() => {
                            const key = crypto.randomUUID();
                            const head = entry.head!;
                            void write.submit(async ({ signal }) => {
                              const result = await confirmBibleEntry(
                                { pid: projectID, kind: id, id: head.id! },
                                { expected_revision: head.revision },
                                { signal, headers: { "Idempotency-Key": key } },
                              );
                              if (
                                result.entry_id !== head.id ||
                                result.version_id !== head.current_version_id
                              )
                                throw new RequestError("invalid_receipt");
                              await entities.mutate();
                            });
                          }}
                        >
                          确认{label}设定
                        </Button>
                      )
                    )}
                  </Item>
                ))}
              </ItemGroup>
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
      {!creating && writeFeedback}
      <footer className={styles.workflowFooter}>
        <Button disabled={write.locked} variant="secondary" onClick={onScript}>
          回到剧本页
        </Button>
        <Button disabled={write.locked} onClick={onEpisodes}>
          生成分集视频
        </Button>
      </footer>
      {upload && (
        <UploadDialog
          projectID={projectID}
          onClose={() => setUpload(false)}
          onUploaded={async () => {
            await media.mutate();
          }}
        />
      )}
    </section>
  );
}
