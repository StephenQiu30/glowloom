"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState, useSyncExternalStore, type Ref } from "react";
import { subscribeContextChange, type RequestContext } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import {
  SelectGroup,
  Select,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import { Dialog, DialogTitle, DialogContent } from "@/components/ui/dialog";

import { DIRECTOR_ACTORS, DIRECTOR_GEOMETRIES } from "./director-assets.ts";
import {
  DIRECTOR_MODELS,
  DIRECTOR_MODEL_CATEGORIES,
  type DirectorBuiltinModel,
} from "./director-model-catalog.ts";
import { DirectorAssetPreview } from "./director-asset-preview.tsx";
import {
  DirectorProjectAssets,
  type DirectorAssetObjectKind,
  type DirectorProjectAssetsProps,
} from "./director-project-assets.tsx";
import "./director-asset-library.css";

export type DirectorAssetLibraryProps = {
  projectID: string;
  context: RequestContext;
  previewsVisible: boolean;
  tab: "actors" | "objects" | "backgrounds";
  disabled?: boolean;
  refreshKey?: number;
  beginProjectSelection: DirectorProjectAssetsProps["beginSelection"];
  onActor: (id: string) => void;
  onPrimitive: (primitive: string) => void;
  onBuiltinModel: (model: DirectorBuiltinModel) => void;
  onLocalImport: (kind: "actor" | "model") => void;
  projectPickerTrigger?: Ref<HTMLButtonElement>;
  onProjectPicker: (
    kind: "model" | "image",
    objectKind: DirectorAssetObjectKind,
  ) => void;
  onCanvasPicker: (kind: "billboard" | "panorama") => void;
};
export function DirectorAssetLibrary(props: DirectorAssetLibraryProps) {
  const current = useSyncExternalStore(
    subscribeContextChange,
    props.context.isCurrent,
    () => true,
  );
  if (!current) return null;
  return <AssetLibrary key={`${props.projectID}/${props.tab}`} {...props} />;
}
function AssetLibrary(props: DirectorAssetLibraryProps) {
  const { tab, disabled, projectID, context, projectPickerTrigger } = props;
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all"),
    [category, setCategory] = useState("all"),
    [background, setBackground] = useState<"billboard" | "panorama">(
      "billboard",
    ),
    [addBackground, setAddBackground] = useState(false);
  const label = tab === "actors" ? "角色" : tab === "objects" ? "物体" : "背景";
  const query = search.trim().toLocaleLowerCase();
  const matches = (name: string) => name.toLocaleLowerCase().includes(query);
  const actors = DIRECTOR_ACTORS.filter((actor) => matches(actor.name));
  const geometries = DIRECTOR_GEOMETRIES.filter(([, name]) => matches(name));
  const models = DIRECTOR_MODELS.filter(
    (model) =>
      (category === "all" || model.category === category) &&
      matches(`${model.name} ${model.categoryLabel}`),
  );
  const objectKind =
    tab === "actors" ? "actor" : tab === "objects" ? "model" : background;
  const showMine = filter === "all" || filter === "mine";
  return (
    <div className="director-asset-library">
      <Input
        aria-label={`搜索素材 · ${label}`}
        placeholder="搜索素材"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <Tabs value={filter} onValueChange={setFilter}>
        <TabsList
          aria-label={`${label}来源`}
          className="w-full *:px-1 *:text-xs"
        >
          <TabsTrigger value="all">全部</TabsTrigger>
          {tab === "objects" && (
            <>
              <TabsTrigger value="geometry">几何体</TabsTrigger>
              <TabsTrigger value="models">物体</TabsTrigger>
            </>
          )}
          <TabsTrigger value="mine">我的</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="director-library-actions">
        {tab !== "backgrounds" ? (
          <>
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() =>
                props.onLocalImport(tab === "actors" ? "actor" : "model")
              }
            >
              导入本地{label}
            </Button>
            <Button
              ref={projectPickerTrigger}
              variant="ghost"
              disabled={disabled}
              onClick={() => props.onProjectPicker("model", objectKind)}
            >
              从项目选择{label}
            </Button>
          </>
        ) : (
          <>
            <Button
              ref={projectPickerTrigger}
              variant="outline"
              disabled={disabled}
              onClick={() => setAddBackground(true)}
            >
              添加背景
            </Button>
            <Tabs
              value={background}
              onValueChange={(value) =>
                setBackground(value as "billboard" | "panorama")
              }
            >
              <TabsList
                aria-label="背景类型"
                className="w-full *:px-1 *:text-xs"
              >
                <TabsTrigger value="panorama">全景背景</TabsTrigger>
                <TabsTrigger value="billboard">平面背景</TabsTrigger>
              </TabsList>
            </Tabs>
          </>
        )}
      </div>
      {showMine && (
        <DirectorProjectAssets
          key={props.refreshKey ?? 0}
          projectID={projectID}
          context={context}
          previewsVisible={props.previewsVisible}
          kind={tab === "backgrounds" ? "image" : "model"}
          objectKind={objectKind}
          search={search}
          disabled={disabled}
          beginSelection={props.beginProjectSelection}
        />
      )}
      {tab === "actors" && filter === "all" && (
        <section aria-label="预设角色">
          <Typeset as="h4">预设</Typeset>
          {!actors.length && (
            <Typeset className="director-library-empty">
              没有匹配的预设角色
            </Typeset>
          )}
          <div className="director-library-grid">
            {actors.map((actor) => (
              <Button
                key={actor.id}
                className="director-library-card"
                variant="ghost"
                disabled={disabled}
                onClick={() => props.onActor(actor.id)}
              >
                <DirectorAssetPreview
                  thumbnail={actor.thumbnail}
                  name={actor.name}
                />
                <span className="director-library-card-label">
                  <Typeset as="span">{actor.name}</Typeset>
                  <Typeset as="small">
                    预设 · 高 {actor.heightM.toFixed(2)} m
                  </Typeset>
                </span>
              </Button>
            ))}
          </div>
        </section>
      )}
      {tab === "objects" && (filter === "all" || filter === "geometry") && (
        <section aria-label="几何体">
          <Typeset as="h4">几何体</Typeset>
          {!geometries.length && (
            <Typeset className="director-library-empty">
              没有匹配的几何体
            </Typeset>
          )}
          <div className="director-library-grid">
            {geometries.map(([id, name]) => (
              <Button
                key={id}
                className="director-library-card"
                variant="ghost"
                disabled={disabled}
                onClick={() => props.onPrimitive(id)}
              >
                <DirectorAssetPreview
                  thumbnail={`/director/geometries/${id}.png`}
                  name={name}
                />
                <span className="director-library-card-label">
                  <Typeset as="span">{name}</Typeset>
                  <Typeset as="small">几何体</Typeset>
                </span>
              </Button>
            ))}
          </div>
        </section>
      )}
      {tab === "objects" && (filter === "all" || filter === "models") && (
        <section aria-label="简模物体">
          <Typeset as="h4">简模物体</Typeset>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger aria-label="简模分类">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部分类</SelectItem>
                {DIRECTOR_MODEL_CATEGORIES.map(([id, label]) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {!models.length && (
            <Typeset className="director-library-empty">
              没有匹配的简模物体
            </Typeset>
          )}
          <div className="director-library-grid">
            {models.map((model) => (
              <Button
                key={model.id}
                className="director-library-card"
                variant="ghost"
                disabled={disabled}
                onClick={() => props.onBuiltinModel(model)}
              >
                <DirectorAssetPreview
                  thumbnail={model.thumbnail}
                  name={model.name}
                />
                <span className="director-library-card-label">
                  <Typeset as="span">{model.name}</Typeset>
                  <Typeset as="small">
                    {model.categoryLabel} · 高 {model.heightM} m
                  </Typeset>
                </span>
              </Button>
            ))}
          </div>
        </section>
      )}
      {addBackground && (
        <Dialog open onOpenChange={setAddBackground}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>添加背景</DialogTitle>

            <Tabs
              value={background}
              onValueChange={(value) =>
                setBackground(value as "billboard" | "panorama")
              }
            >
              <TabsList
                aria-label="添加背景类型"
                className="w-full *:px-1 *:text-xs"
              >
                <TabsTrigger value="panorama">全景背景</TabsTrigger>
                <TabsTrigger value="billboard">平面背景</TabsTrigger>
              </TabsList>
            </Tabs>
            <Typeset>
              {background === "panorama"
                ? "全景图片环绕场景，使用完整的等距柱状投影图片。"
                : "平面图片作为布景，选定后点击地面放置。"}
            </Typeset>
            <Button
              disabled={disabled}
              onClick={() => {
                setAddBackground(false);
                props.onProjectPicker("image", background);
              }}
            >
              从项目选择
            </Button>
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setAddBackground(false);
                props.onCanvasPicker(background);
              }}
            >
              从画布选择
            </Button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
