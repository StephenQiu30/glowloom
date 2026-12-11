"use client";

import { useId, useSyncExternalStore } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldTitle } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Box, Check, Scaling } from "lucide-react";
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
import styles from "./conversation-media-settings.module.css";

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
    <Tabs defaultValue="video" className="gap-0">
      <TabsList
        variant="line"
        aria-label="媒体创作设置"
        className={styles.tabs}
      >
        {kinds.map((kind) => (
          <TabsTrigger key={kind} value={kind}>
            {mediaKinds[kind]}
          </TabsTrigger>
        ))}
      </TabsList>
      <Separator />
      {kinds.map((kind) => (
        <TabsContent key={kind} value={kind} className="pt-3">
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
  const fields = mediaParameters
    .map((group) => {
      const key = group.keys.find((key) => params[key] !== undefined);
      const selected = key ? params[key] : undefined;
      const choices = parameterChoices(schemas, group.keys, params);
      return { group, key, selected, choices };
    })
    .filter(({ selected, choices }) => selected || choices.size > 0);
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
    <FieldGroup className={styles.fields}>
      <Field data-disabled={disabled || undefined}>
        <FieldTitle id={modelLabel} className="sr-only">
          {mediaKinds[kind]}模型
        </FieldTitle>
        <ToggleGroup
          type="single"
          variant="subtle"
          orientation="vertical"
          spacing={1}
          aria-labelledby={modelLabel}
          className={styles.modelList}
          disabled={disabled}
          value={preference.release_id ?? "smart"}
          onValueChange={selectModel}
        >
          <ToggleGroupItem value="smart">
            <span className={styles.modelIcon}>
              <Box aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 truncate">智能模型</span>
            {!preference.release_id && <Check aria-hidden="true" />}
          </ToggleGroupItem>
          {preference.release_id && !current && (
            <ToggleGroupItem disabled value={preference.release_id}>
              <span className={styles.modelIcon}>
                <Box aria-hidden="true" />
              </span>
              <span className="truncate">
                {preference.model_key} · 当前不可用
              </span>
            </ToggleGroupItem>
          )}
          {models.map((model) => (
            <ToggleGroupItem key={model.release} value={model.release}>
              <span className={styles.modelIcon}>
                {model.providerAdapterKey || model.providerLogoAssetID ? (
                  <ProviderLogo
                    adapterKey={model.providerAdapterKey}
                    logoAssetID={model.providerLogoAssetID}
                    iconOnly
                  />
                ) : (
                  <Box aria-hidden="true" />
                )}
              </span>
              <span className="min-w-0 flex-1 truncate" title={model.name}>
                {model.name}
              </span>
              {current?.release === model.release && (
                <Check aria-hidden="true" />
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
      {fields.length > 0 && (
        <>
          <Separator orientation="vertical" className="max-sm:hidden" />
          <Separator className="sm:hidden" />
          <FieldGroup className={styles.parameters}>
            {fields.map(({ group, key, selected, choices }) => {
              const fieldID = id + group.keys[0];
              const ratio = group.keys[0] === "aspect_ratio";
              const stale =
                selected && key && choices.get(selected)?.[key] !== selected;
              return (
                <Field key={fieldID} data-disabled={disabled || undefined}>
                  <FieldTitle id={fieldID}>{group.label}</FieldTitle>
                  <ToggleGroup
                    type="single"
                    variant="subtle"
                    size="sm"
                    aria-labelledby={fieldID}
                    spacing={1}
                    className={cn(
                      styles.parameterTrack,
                      ratio && styles.ratioTrack,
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
                      {ratio && <Scaling aria-hidden="true" />}智能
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
          </FieldGroup>
        </>
      )}
    </FieldGroup>
  );
}
