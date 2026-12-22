"use client";

import { useId, useSyncExternalStore } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Box, Scaling } from "lucide-react";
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
    <Tabs defaultValue="video">
      <TabsList variant="line" aria-label="媒体创作设置">
        {kinds.map((kind) => (
          <TabsTrigger key={kind} value={kind}>
            {mediaKinds[kind]}
          </TabsTrigger>
        ))}
      </TabsList>
      <Separator />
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
    return <FieldDescription>选择创作空间后可设置媒体偏好。</FieldDescription>;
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
      <FieldDescription role="status">
        正在读取{mediaKinds[kind]}模型…
      </FieldDescription>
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
    <FieldGroup
      className={cn("gap-3", fields.length > 0 && "grid @md:grid-cols-2")}
    >
      <FieldSet className="min-w-0" disabled={disabled}>
        <FieldLegend id={modelLabel} className="sr-only">
          {mediaKinds[kind]}模型
        </FieldLegend>
        <RadioGroup
          aria-labelledby={modelLabel}
          className="max-h-36 min-w-0 gap-1 overflow-y-auto p-1 @md:max-h-56"
          disabled={disabled}
          value={preference.release_id ?? "smart"}
          onValueChange={selectModel}
        >
          <MediaModelOption value="smart" name="智能模型" />
          {preference.release_id && !current && (
            <MediaModelOption
              disabled
              value={preference.release_id}
              name={`${preference.model_key} · 当前不可用`}
            />
          )}
          {models.map((model) => (
            <MediaModelOption
              key={model.release}
              value={model.release}
              name={model.name}
              adapterKey={model.providerAdapterKey}
              logoAssetID={model.providerLogoAssetID}
              logoUrl={model.providerLogoUrl}
            />
          ))}
        </RadioGroup>
        {!models.length && (
          <FieldDescription role="status">
            暂无可用{mediaKinds[kind]}模型
          </FieldDescription>
        )}
      </FieldSet>
      {fields.length > 0 && (
        <FieldGroup className="min-w-0">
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
                  spacing={1}
                  size="sm"
                  aria-labelledby={fieldID}
                  className="max-w-full flex-wrap bg-foreground/5 p-1 *:data-[state=on]:bg-foreground/15 *:data-[state=on]:shadow-xs *:data-[state=on]:ring-1 *:data-[state=on]:ring-foreground/20"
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
      )}
    </FieldGroup>
  );
}

function MediaModelOption({
  value,
  name,
  adapterKey,
  logoAssetID,
  logoUrl,
  disabled,
}: {
  value: string;
  name: string;
  adapterKey?: string;
  logoAssetID?: string;
  logoUrl?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <FieldLabel htmlFor={id} className="min-w-0 *:data-[slot=field]:p-2">
      <Field orientation="horizontal" data-disabled={disabled || undefined}>
        <span
          className="grid w-5 shrink-0 place-items-center"
          aria-hidden="true"
        >
          {adapterKey || logoAssetID || logoUrl ? (
            <ProviderLogo
              adapterKey={adapterKey}
              logoAssetID={logoAssetID}
              logoUrl={logoUrl}
              iconOnly
            />
          ) : (
            <Box />
          )}
        </span>
        <FieldTitle
          id={id + "-label"}
          className="block min-w-0 flex-1 truncate"
          title={name}
        >
          {name}
        </FieldTitle>
        <RadioGroupItem
          id={id}
          aria-labelledby={id + "-label"}
          value={value}
          disabled={disabled}
        />
      </Field>
    </FieldLabel>
  );
}
