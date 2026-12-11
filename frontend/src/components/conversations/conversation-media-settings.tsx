"use client";

import { useId, useSyncExternalStore } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Field, FieldTitle } from "@/components/ui/field";
import { Check, Layers, Scaling } from "lucide-react";
import {
  generationAspectRatioLabel,
  generationImageSizeLabel,
  generationQualityLabel,
  RatioShape,
} from "@/components/generation/generation-parameters";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { cn } from "cn";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { readProjectModelCatalog } from "@/lib/project-model-catalog";
import { getRequestContext, subscribeContextChange } from "@/lib/request";
import {
  bindPreferenceParams,
  mediaCatalog,
  mediaKinds,
  mediaParameters,
  parameterChoices,
  type MediaKind,
  type MediaPreference,
  type MediaPreferences,
} from "./conversation-media-preferences";
import styles from "@/components/generation/composer.module.css";

interface Props {
  projectID: string;
  authorized: boolean;
  disabled?: boolean;
  value: MediaPreferences;
  onChange: (next: MediaPreferences) => void;
}

const kinds = Object.keys(mediaKinds) as MediaKind[];

export function ConversationMediaSettings({
  value,
  onChange,
  ...props
}: Props) {
  return (
    <Tabs defaultValue="video" className="gap-2">
      <TabsList variant="line" aria-label="媒体创作设置" className="self-start">
        {kinds.map((kind) => (
          <TabsTrigger key={kind} value={kind}>
            {mediaKinds[kind]}
          </TabsTrigger>
        ))}
      </TabsList>
      {kinds.map((kind) => (
        <TabsContent key={kind} value={kind}>
          <MediaSettingsFields
            kind={kind}
            preference={value[kind] ?? {}}
            {...props}
            onChange={(preference) => {
              const next = { ...value };
              if (preference.model_key || preference.params)
                next[kind] = preference;
              else delete next[kind];
              onChange(next);
            }}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}

function MediaSettingsFields({
  kind,
  projectID,
  authorized,
  disabled,
  preference,
  onChange,
}: Omit<Props, "value" | "onChange"> & {
  kind: MediaKind;
  preference: MediaPreference;
  onChange: (next: MediaPreference) => void;
}) {
  const id = useId();
  const context = useSyncExternalStore(
    subscribeContextChange,
    getRequestContext,
    () => null,
  );
  const catalog = useSWR(
    authorized && projectID && context
      ? (["conversation-media-models", context.key, projectID, kind] as const)
      : null,
    async ([, , project, kind]) =>
      mediaCatalog(
        await readProjectModelCatalog({
          project_id: project,
          capability: kind + ".generate",
          limit: 200,
        }),
        kind,
      ),
    { shouldRetryOnError: false },
  );
  if (!authorized || !projectID)
    return (
      <p className="text-sm text-muted-foreground">
        选择创作空间后可设置媒体偏好。
      </p>
    );
  if (catalog.error)
    return (
      <div
        role="status"
        className="flex items-center justify-between gap-2 text-sm text-muted-foreground"
      >
        无法读取{mediaKinds[kind]}模型
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={catalog.isValidating}
          onClick={() => void catalog.mutate()}
        >
          重试
        </Button>
      </div>
    );
  if (!catalog.data)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        正在读取{mediaKinds[kind]}模型…
      </p>
    );
  const models = catalog.data;
  const current = models.find(
    (m) =>
      m.key === preference.model_key && m.release === preference.release_id,
  );
  const schemas = preference.release_id
    ? (current?.schemas ?? [])
    : models.flatMap((model) => model.schemas);
  const params = preference.params ?? {};
  function selectModel(release: string) {
    if (!release) return;
    const model = models.find((entry) => entry.release === release);
    const bound = model
      ? model.schemas
          .map((fields) => bindPreferenceParams(fields, params))
          .find(Boolean)
      : preference.params;
    onChange({
      ...(model ? { model_key: model.key, release_id: model.release } : {}),
      ...(bound && Object.keys(bound).length ? { params: bound } : {}),
    });
  }
  const modelLabel = id + "-model";
  return (
    <div className="grid min-w-0 items-start gap-3 border-t pt-2 sm:grid-cols-2 sm:gap-4">
      <Field>
        <FieldTitle id={modelLabel} className="sr-only">
          {mediaKinds[kind]}模型
        </FieldTitle>
        <ToggleGroup
          type="single"
          orientation="vertical"
          spacing={1}
          aria-labelledby={modelLabel}
          className="max-h-36 w-full overflow-y-auto px-1 py-1 sm:max-h-64"
          disabled={disabled}
          value={preference.release_id ?? "smart"}
          onValueChange={selectModel}
        >
          <ToggleGroupItem
            value="smart"
            className="min-h-9 justify-start px-2 pointer-coarse:min-h-11"
          >
            <Layers />
            智能模型
            {!preference.release_id && <Check className="ml-auto" />}
          </ToggleGroupItem>
          {preference.release_id && !current && (
            <ToggleGroupItem
              disabled
              value={preference.release_id}
              className="min-h-9 justify-start px-2"
            >
              <span className="truncate">
                {preference.model_key} · 当前不可用
              </span>
            </ToggleGroupItem>
          )}
          {models.map((model) => (
            <ToggleGroupItem
              key={model.release}
              value={model.release}
              className="min-h-9 justify-start px-2 pointer-coarse:min-h-11"
            >
              {(model.providerAdapterKey || model.providerLogoAssetID) && (
                <ProviderLogo
                  adapterKey={model.providerAdapterKey}
                  logoAssetID={model.providerLogoAssetID}
                  iconOnly
                />
              )}
              <span className="truncate" title={model.name}>
                {model.name}
              </span>
              {current?.release === model.release && (
                <Check className="ml-auto" />
              )}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {!models.length && (
          <p role="status" className="text-sm text-muted-foreground">
            暂无可用{mediaKinds[kind]}模型
          </p>
        )}
      </Field>
      <div className="grid min-w-0 content-start gap-3 empty:hidden sm:border-l sm:pl-4">
        {mediaParameters.map((group) => {
          const key = group.keys.find((key) => params[key] !== undefined);
          const selected = key ? params[key] : undefined;
          const choices = parameterChoices(schemas, group.keys, params);
          if (!selected && !choices.size) return null;
          const fieldID = id + group.keys[0];
          const ratio = group.keys[0] === "aspect_ratio";
          const stale =
            selected && key && choices.get(selected)?.[key] !== selected;
          return (
            <Field key={fieldID}>
              <FieldTitle id={fieldID}>{group.label}</FieldTitle>
              <ToggleGroup
                type="single"
                aria-labelledby={fieldID}
                spacing={1}
                className={cn(
                  styles.parameterOptions,
                  "bg-muted",
                  ratio && styles.ratioOptions,
                )}
                disabled={disabled}
                value={selected ? "value:" + selected : "smart"}
                onValueChange={(choice) => {
                  if (!choice) return;
                  const remaining = { ...params };
                  for (const key of group.keys) delete remaining[key];
                  const bound =
                    choices.get(choice.slice("value:".length)) ?? remaining;
                  const updated = { ...preference };
                  if (Object.keys(bound).length) updated.params = bound;
                  else delete updated.params;
                  onChange(updated);
                }}
              >
                <ToggleGroupItem value="smart">
                  {ratio && <Scaling />}智能
                </ToggleGroupItem>
                {stale && (
                  <ToggleGroupItem disabled value={"value:" + selected}>
                    {selected} · 当前不可用
                  </ToggleGroupItem>
                )}
                {[...choices.keys()]
                  .filter((value) => !stale || value !== selected)
                  .map((value) => (
                    <ToggleGroupItem key={value} value={"value:" + value}>
                      {ratio && <RatioShape value={value} />}
                      <span>
                        {ratio
                          ? generationAspectRatioLabel(value)
                          : group.keys[0] === "quality"
                            ? generationQualityLabel(value)
                            : generationImageSizeLabel(value)}
                      </span>
                    </ToggleGroupItem>
                  ))}
              </ToggleGroup>
            </Field>
          );
        })}
      </div>
    </div>
  );
}
