"use client";

import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import styles from "./project-workspace.module.css";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ListPagination } from "@/components/layout/list-pagination";
import type { PageSize } from "@/lib/pagination";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ContentState } from "@/components/layout/content-state";
import { Item, ItemGroup, ItemTitle } from "@/components/ui/item";

import { AudioLines, FileText } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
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
import { useScriptWrite } from "./use-script-write";
import { Button } from "@/components/ui/button";
import { PageBar } from "@/components/layout/page-toolbar";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

const kinds = [
  { id: "character", label: "角色" },
  { id: "location", label: "场景" },
  { id: "prop", label: "道具" },
] as const;
type Kind = (typeof kinds)[number]["id"];
export type ProductionAssetTab = Kind | "media";

export function ProductionAssets({
  active,
  tab,
  onTabChange,
  projectID,
  owner,
  writable,
  canvas,
  onLock,
}: {
  active: boolean;
  tab: ProductionAssetTab;
  onTabChange: (tab: ProductionAssetTab) => void;
  projectID: string;
  owner: string;
  writable: boolean;
  canvas: string;
  onLock: (locked: boolean) => void;
}) {
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);
  const [upload, setUpload] = useState(false);
  const [preview, setPreview] = useState<string>();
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
    active && tab === "media"
      ? [owner, projectID, "production-media", pageSize, cursor]
      : null,
    () => listMediaAssets({ pid: projectID, limit: pageSize, cursor }),
  );
  const entities = useSWR(
    active && tab !== "media"
      ? [owner, projectID, "production-assets", tab]
      : null,
    () => listBibleEntries({ pid: projectID, kind: tab as Kind }),
  );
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
      void entities.mutate();
    });
  }

  return (
    <section className={styles.surface}>
      <h2 className="sr-only">制作资产库</h2>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (!write.locked) onTabChange(value as ProductionAssetTab);
        }}
      >
        <PageBar
          inline
          label="资产操作"
          filters={
            <OverflowNavigation label="制作资产分类">
              <TabsList variant="pill" aria-label="制作资产分类">
                <TabsTrigger value="media" disabled={write.locked}>
                  项目素材
                </TabsTrigger>
                {kinds.map(({ id, label }) => (
                  <TabsTrigger key={id} value={id} disabled={write.locked}>
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </OverflowNavigation>
          }
        >
          <div className="flex flex-wrap gap-2">
            {writable && (
              <Button onClick={() => setUpload(true)}>上传项目素材</Button>
            )}
            <Button variant="ghost" asChild>
              <Link href={canvas}>在画布使用素材</Link>
            </Button>
          </div>
        </PageBar>
        <TabsContent value="media">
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
          {media.data && !media.data.items?.length && (
            <ContentState title="暂无项目素材" />
          )}
          <div className={styles.mediaGrid}>
            {media.data?.items?.map((asset) => {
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
                  <Button
                    variant="ghost"
                    type="button"
                    className={styles.mediaTile}
                    aria-label={`预览 ${name}`}
                    title={name}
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
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex-1 truncate">{name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {asset.duration_ms
                          ? `${(asset.duration_ms / 1000).toFixed(1)} 秒`
                          : label}
                      </span>
                    </span>
                  </Button>
                  {preview === id && (
                    <Dialog
                      open
                      onOpenChange={(open) => {
                        if (!open) setPreview(undefined);
                      }}
                    >
                      <DialogContent className="sm:max-w-3xl">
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
          <ListPagination
            mode="cursor"
            label="项目素材分页"
            current={cursors.length}
            pageSize={pageSize}
            hasNextPage={Boolean(media.data?.next_cursor)}
            disabled={media.isLoading}
            onPageChange={(next) => {
              if (next < cursors.length) setCursors(cursors.slice(0, -1));
              else if (media.data?.next_cursor)
                setCursors([...cursors, media.data.next_cursor]);
            }}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setCursors([undefined]);
            }}
          />
        </TabsContent>
        {kinds.map(({ id, label }) => (
          <TabsContent key={id} value={id}>
            {writable && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  create(id);
                }}
              >
                <FieldGroup className={styles.assetForm}>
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
                  <Button disabled={write.locked || !name.trim()}>
                    新建{label}
                  </Button>
                </FieldGroup>
              </form>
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
                      <span>已确认</span>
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
      {write.error && (
        <Alert role="alert">
          <AlertDescription>
            {write.error}{" "}
            {write.unknown && (
              <Button
                disabled={write.pending}
                onClick={() => void write.submit()}
              >
                重试原操作
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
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
