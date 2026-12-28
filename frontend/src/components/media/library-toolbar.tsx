"use client";

import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { CollectionFilterBar } from "@/components/layout/collection-filter-bar";
import type { ReactNode } from "react";
import Link from "next/link";

import {
  Copy,
  CheckSquare,
  FolderPlus,
  ListChecks,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  CanvasToolbarButton,
  CanvasToolbarGroup,
} from "@/components/canvas-editor/controls/canvas-toolbar-primitives";
import {
  CanvasAssetLayoutButton,
  type CanvasAssetLayout,
} from "@/components/canvas-editor/controls/canvas-asset-toolbar";
import { PageHeader } from "@/components/layout/page-header";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { OptionSelect } from "@/components/ui/option-select";
export const mediaKinds = [
  { id: "image", label: "图片" },
  { id: "video", label: "视频" },
  { id: "audio", label: "音频" },
  { id: "document", label: "文档" },
  { id: "model", label: "3D" },
];
export type LibraryFilter = {
  kind: string;
  search: string;
  favorite: boolean;
  trash: boolean;
  folder: string;
  order: string;
  recent: boolean;
};
const orders = [
  { value: "updated_desc", label: "最近修改" },
  { value: "updated_asc", label: "最早修改" },
  { value: "name_asc", label: "名称顺序" },
];

export function LibraryToolbar({
  writable = true,
  personal = true,
  filter,
  onFilter,
  disabled,
  locked,
  batch,
  batchActions,
  canCreateFolder,
  onBatch,
  onFolder,
  onUpload,
  onImport,
  onBack,
  panel,
}: {
  writable?: boolean;
  personal?: boolean;
  filter: LibraryFilter;
  onFilter: (filter: LibraryFilter) => void;
  disabled: boolean;
  locked: boolean;
  batch: boolean;
  batchActions: ReactNode;
  canCreateFolder: boolean;
  onBatch: () => void;
  onFolder: () => void;
  onUpload: () => void;
  onImport?: () => void;
  onBack?: false | (() => void);
  panel?: {
    search: ReactNode;
    layout: CanvasAssetLayout;
    onLayoutChange: (layout: CanvasAssetLayout) => void;
  };
}) {
  const inactive = disabled || locked;
  const fields = (
    <>
      {panel && (
        <OptionSelect
          label="素材类型"
          disabled={inactive}
          value={filter.kind}
          options={mediaKinds.map((k) => ({ value: k.id, label: k.label }))}
          onValueChange={(kind) => onFilter({ ...filter, kind })}
        />
      )}
      <OptionSelect
        label="显示范围"
        disabled={inactive}
        value={filter.favorite ? "favorite" : filter.trash ? "trash" : "all"}
        options={[
          { value: "all", label: "全部素材" },
          ...(personal ? [{ value: "favorite", label: "仅显示收藏" }] : []),
          { value: "trash", label: "回收站" },
        ]}
        onValueChange={(scope) =>
          onFilter({
            ...filter,
            trash: scope === "trash",
            favorite: scope === "favorite",
            folder: scope === "trash" || filter.trash ? "" : filter.folder,
          })
        }
      />
      <OptionSelect
        label="素材排序"
        disabled={inactive}
        options={orders}
        value={filter.order}
        onValueChange={(order) => onFilter({ ...filter, order })}
      />
      {panel && (
        <Button
          variant="outline"
          disabled={inactive}
          aria-pressed={filter.recent}
          onClick={() => onFilter({ ...filter, recent: !filter.recent })}
        >
          最近 30 天
        </Button>
      )}
    </>
  );
  if (panel)
    return (
      <>
        <div className="canvas-asset-tools">
          {panel.search}
          <CanvasToolbarGroup appearance="plain" aria-label="参考素材工具">
            {writable && (
              <CanvasToolbarButton
                aria-label="多选素材"
                title={batch ? "退出多选" : "多选素材"}
                aria-pressed={batch}
                disabled={inactive}
                onClick={onBatch}
              >
                <ListChecks />
              </CanvasToolbarButton>
            )}
            {writable && !batch && (
              <>
                {onImport && (
                  <CanvasToolbarButton
                    disabled={inactive}
                    aria-label="从个人空间复制"
                    title="从个人空间复制"
                    onClick={onImport}
                  >
                    <Copy />
                  </CanvasToolbarButton>
                )}
                <CanvasToolbarButton
                  disabled={inactive || !canCreateFolder}
                  aria-label="新建文件夹"
                  title="新建文件夹"
                  onClick={onFolder}
                >
                  <FolderPlus />
                </CanvasToolbarButton>
              </>
            )}
            <CanvasAssetLayoutButton
              layout={panel.layout}
              onChange={panel.onLayoutChange}
            />
            {writable && (
              <CanvasToolbarButton
                aria-label="上传素材"
                title="上传素材"
                disabled={inactive}
                onClick={onUpload}
              >
                <Upload />
              </CanvasToolbarButton>
            )}
          </CanvasToolbarGroup>
        </div>
        <div className="flex flex-wrap items-center gap-2">{fields}</div>
        {batch && batchActions}
      </>
    );
  return (
    <>
      {onBack !== false && <PageHeader title="参考素材" hideTitle />}
      <PageActionToolbar
        label="参考素材工具栏"
        selection={batch}
        filters={
          <>
            {onBack === false ? null : onBack ? (
              <Button
                size="lg"
                variant="ghost"
                disabled={locked}
                onClick={onBack}
              >
                返回资产
              </Button>
            ) : (
              <Button size="lg" variant="ghost" asChild>
                <Link href="/assets">返回资产</Link>
              </Button>
            )}
            {!batch && (
              <CollectionFilterBar aria-label="参考素材筛选">
                <ToggleGroup
                  data-density="toolbar"
                  spacing={1}
                  type="single"
                  value={filter.kind}
                  onValueChange={(kind) => {
                    if (kind) onFilter({ ...filter, kind });
                  }}
                  aria-label="素材类型"
                >
                  {mediaKinds.map((kind) => (
                    <ToggleGroupItem
                      key={kind.id}
                      value={kind.id}
                      disabled={inactive}
                    >
                      {kind.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {fields}
                <Button
                  variant={filter.recent ? "secondary" : "ghost"}
                  data-active={filter.recent || undefined}
                  size="lg"
                  disabled={inactive}
                  aria-pressed={filter.recent}
                  onClick={() =>
                    onFilter({ ...filter, recent: !filter.recent })
                  }
                >
                  最近30天
                </Button>
              </CollectionFilterBar>
            )}
          </>
        }
      >
        {!writable ? null : batch ? (
          batchActions
        ) : (
          <>
            <Button
              variant="ghost"
              size="lg"
              disabled={inactive}
              onClick={onBatch}
              aria-pressed={batch}
            >
              <CheckSquare data-icon="inline-start" />
              批量操作
            </Button>
            <Button
              variant="ghost"
              size="lg"
              disabled={inactive || !canCreateFolder}
              onClick={onFolder}
            >
              <FolderPlus data-icon="inline-start" />
              新建文件夹
            </Button>
            {onImport && (
              <Button
                variant="ghost"
                size="lg"
                disabled={inactive}
                onClick={onImport}
              >
                <Copy data-icon="inline-start" />
                从个人空间复制
              </Button>
            )}
            <Button
              size="lg"
              aria-label="上传素材"
              disabled={inactive}
              onClick={onUpload}
            >
              <Upload data-icon="inline-start" />
              <span className="library-upload-label">上传素材</span>
              <span className="library-upload-short-label">上传</span>
            </Button>
          </>
        )}
      </PageActionToolbar>
    </>
  );
}
