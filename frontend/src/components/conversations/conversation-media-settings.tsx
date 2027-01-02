"use client";

import { type ReactNode, useId, useSyncExternalStore } from "react";
import useSWR from "swr";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import {
  ModelSelectorList,
  type ModelOption,
} from "@/components/ui/assistant-ui/elements/model-selector";
import { Separator } from "@/components/ui/separator";
import { Box, Scaling } from "lucide-react";
import {
  generationAspectRatioLabel,
  generationImageSizeLabel,
  generationQualityLabel,
  RatioShape,
} from "@/components/generation/generation-parameters";
import { imageDimensions } from "@/components/generation/image-dimensions";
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
  chatModel,
  ...props
}: Props & { chatModel?: ReactNode }) {
  return (
    <Tabs defaultValue={chatModel ? "chat" : "video"} className="gap-0">
      <TabsList
        variant="line"
        aria-label={chatModel ? "模型与偏好" : "媒体创作设置"}
        className="gap-5 px-2 aria-[orientation=horizontal]:h-10"
      >
        {[...kinds, ...(chatModel ? ["chat" as const] : [])].map((kind) => (
          <TabsTrigger
            key={kind}
            value={kind}
            className="group-data-[variant=line]/tabs-list:px-0 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 group-data-[variant=line]/tabs-list:data-active:bg-transparent data-active:after:bg-foreground dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent"
          >
            {kind === "chat" ? "对话" : mediaKinds[kind]}
          </TabsTrigger>
        ))}
      </TabsList>
      <Separator />
      {chatModel && (
        <TabsContent
          value="chat"
          className="min-h-72 pt-2 [&_[data-slot=model-selector-list]]:max-h-58"
        >
          {chatModel}
        </TabsContent>
      )}
      {kinds.map((kind) => (
        <TabsContent key={kind} value={kind} className="pt-2 @md:min-h-72">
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
  const choices: ModelOption[] = [
    { id: "smart", name: "智能模型", icon: <Box aria-hidden /> },
  ];
  if (preference.release_id && !current) {
    choices.push({
      id: preference.release_id,
      name: `${preference.model_key} · 当前不可用`,
      disabled: true,
    });
  }
  for (const model of models) {
    choices.push({
      id: model.release,
      name: model.name,
      icon: (
        <ProviderLogo
          adapterKey={model.providerAdapterKey}
          logoAssetID={model.providerLogoAssetID}
          logoUrl={model.providerLogoUrl}
          className="size-(--ui-icon-size)"
          iconOnly
        />
      ),
    });
  }
  const label = mediaKinds[kind] + "模型";
  return (
    <FieldGroup
      className={cn(
        "gap-3",
        fields.length > 0 && "grid @md:grid-cols-[1fr_auto_1fr]",
      )}
    >
      <FieldSet
        className="min-w-0 [&_[data-slot=model-selector-list]]:h-36 @md:[&_[data-slot=model-selector-list]]:h-56"
        disabled={disabled}
      >
        <FieldLegend className="sr-only">{label}</FieldLegend>
        <ModelSelectorList
          label={label}
          models={choices}
          disabled={disabled}
          value={preference.release_id ?? "smart"}
          onValueChange={selectModel}
        />
        {!models.length && (
          <FieldDescription role="status">
            暂无可用{mediaKinds[kind]}模型
          </FieldDescription>
        )}
      </FieldSet>
      {fields.length > 0 && (
        <>
          <Separator orientation="vertical" className="hidden @md:block" />
          <FieldGroup className="min-w-0 px-1 py-2">
            {fields.map(({ group, key, selected, choices }) => (
              <ParameterOptions
                key={group.label}
                group={group}
                disabled={disabled}
                selected={selected}
                stale={
                  !!selected &&
                  !!key &&
                  choices.get(selected)?.[key] !== selected
                }
                values={[...choices.keys()]}
                onSelect={(value) => {
                  const next = { ...preference };
                  const remaining = { ...params };
                  for (const key of group.keys) delete remaining[key];
                  const updated = value ? choices.get(value) : remaining;
                  if (!updated) return;
                  if (Object.keys(updated).length) next.params = updated;
                  else delete next.params;
                  onChange(next);
                }}
              />
            ))}
          </FieldGroup>
        </>
      )}
    </FieldGroup>
  );
}

function aspect(value: string) {
  const [width, height] = value.split(":").map(Number);
  return width > 0 && height > 0 ? width / height : 0;
}

function ParameterOptions({
  group,
  selected,
  stale,
  values,
  disabled,
  onSelect,
}: {
  group: (typeof mediaParameters)[number];
  selected?: string;
  stale: boolean;
  values: string[];
  disabled?: boolean;
  onSelect: (value?: string) => void;
}) {
  const id = useId();
  const kind = group.keys[0];
  const ratio = kind === "aspect_ratio";
  const resolution = kind === "resolution";
  const options = ratio
    ? values.toSorted((a, b) => aspect(b) - aspect(a))
    : values;
  const pixelSizes = kind === "size" && values.some(imageDimensions);
  function optionLabel(value?: string) {
    if (!value) return "智能";
    if (ratio) return generationAspectRatioLabel(value);
    if (resolution) return value.toUpperCase();
    if (kind === "quality") return generationQualityLabel(value);
    return generationImageSizeLabel(value);
  }
  const control = (
    <ToggleGroup
      type="single"
      spacing={1}
      size="sm"
      aria-labelledby={id}
      className={cn(
        "w-full gap-0.5 bg-foreground/5 p-0.5 *:data-[state=on]:bg-foreground/10 *:data-[state=on]:text-foreground",
        ratio
          ? "grid grid-cols-[repeat(auto-fit,minmax(3rem,1fr))]"
          : pixelSizes
            ? "grid grid-cols-[repeat(auto-fit,minmax(5.375rem,1fr))]"
            : !resolution && "flex-wrap",
      )}
      disabled={disabled}
      value={selected ? "value:" + selected : "smart"}
      onValueChange={(choice) => {
        if (choice)
          onSelect(
            choice === "smart" ? undefined : choice.slice("value:".length),
          );
      }}
    >
      {[undefined, ...options]
        .filter((value) => !stale || value !== selected)
        .map((value) => (
          <ToggleGroupItem
            key={value ? "value:" + value : "smart"}
            value={value ? "value:" + value : "smart"}
            className={cn(
              "text-xs text-muted-foreground focus-visible:ring-inset",
              ratio
                ? "h-14 flex-col gap-1 px-1"
                : "h-8 flex-auto px-2 pointer-coarse:min-h-11",
              pixelSizes &&
                "h-auto min-h-8 px-1 wrap-anywhere whitespace-normal",
            )}
          >
            {ratio && (
              <span className="flex h-5 items-center justify-center">
                {value ? (
                  <RatioShape
                    value={value}
                    fallback={<Scaling aria-hidden />}
                  />
                ) : (
                  <Scaling aria-hidden />
                )}
              </span>
            )}
            {optionLabel(value)}
          </ToggleGroupItem>
        ))}
      {stale && (
        <ToggleGroupItem
          disabled
          className="col-span-full h-auto wrap-anywhere whitespace-normal"
          value={"value:" + selected}
        >
          {selected} · 当前不可用
        </ToggleGroupItem>
      )}
    </ToggleGroup>
  );
  return (
    <Field className="min-w-0 gap-1.5" data-disabled={disabled || undefined}>
      <FieldTitle id={id} className="text-xs text-muted-foreground">
        {group.label}
      </FieldTitle>
      {resolution ? (
        <OverflowNavigation label={group.label}>{control}</OverflowNavigation>
      ) : (
        control
      )}
    </Field>
  );
}
