import { useState, type Ref } from "react";
import { ChevronRight, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Toolbar } from "@/components/ui/toolbar";
import {
  arkEmbedding,
  modelPreset,
  type AiServiceConfiguration,
  type GatewayPreset,
} from "@/lib/ai-service-admin";
import { modelCapabilityCategories } from "./admin-fields";

export type SetupModel = {
  id: string;
  title: string;
  upstream: string;
  capability?: string;
  preset?: GatewayPreset;
  candidateID?: string;
  candidateState?: "active" | "verifying" | "prepared";
};

export type SetupProvider = {
  id: string;
  name: string;
  models: SetupModel[];
};

const preferredProviders = [
  "volcengine_ark",
  "deepseek",
  "openai",
  "openrouter",
];

export function setupProviders(
  configuration: AiServiceConfiguration,
  scope?: string,
) {
  const presets = (configuration.model_presets ?? []).filter(
    (preset) =>
      preset.capability === "text.generate" ||
      (preset.capability === "text.embed" &&
        preset.protocols?.includes(arkEmbedding.protocol)) ||
      configuration.media_drivers.some(
        (driver) =>
          driver.key === preset.adapter && driver.parameters[preset.capability],
      ),
  );
  const providers = new Map<string, SetupProvider>();
  function add(adapter: string, name: string, model: SetupModel) {
    const provider = providers.get(adapter) ?? {
      id: adapter,
      name,
      models: [],
    };
    provider.models.push(model);
    providers.set(adapter, provider);
  }

  const selectable = new Map([
    ["active", 0],
    ["verifying", 1],
    ["prepared", 2],
  ]);
  const candidates = [...configuration.onboarding].sort(
    (a, b) => (selectable.get(a.state) ?? 3) - (selectable.get(b.state) ?? 3),
  );
  const presetKeys = new Set<string>();
  for (const review of candidates) {
    const state = review.state;
    if (state !== "active" && state !== "verifying" && state !== "prepared")
      continue;
    if (
      state === "prepared" &&
      scope &&
      review.scope_id &&
      review.scope_id !== scope
    )
      continue;
    if (
      state === "active" &&
      !(
        configuration.models.some(
          ({ model, enabled }) => model.id === review.model_id && enabled,
        ) &&
        configuration.routes.some(
          ({ route, enabled }) =>
            route.id === review.id &&
            enabled &&
            configuration.credentials.some(
              ({ id, state }) => id === route.credential && state === "active",
            ),
        )
      )
    )
      continue;
    const model = configuration.models.find(
      ({ model }) => model.id === review.model_id,
    )?.model;
    const preset =
      (model &&
        modelPreset(
          presets,
          model,
          review.provider_key,
          review.upstream_model,
        )) ??
      presets.find(
        ({ adapter, upstream }) =>
          adapter === review.provider_key && upstream === review.upstream_model,
      );
    const adapter = preset?.adapter ?? review.provider_key ?? "other";
    if (preset && presetKeys.has(preset.key)) continue;
    if (preset) presetKeys.add(preset.key);

    add(
      adapter,
      preset?.provider ??
        configuration.media_drivers.find(({ key }) => key === adapter)?.name ??
        review.provider_key ??
        "其他供应商",
      {
        id: review.id,
        title:
          model?.name && model.name !== review.upstream_model
            ? model.name
            : (preset?.name ?? review.upstream_model),
        upstream: review.upstream_model,
        capability: preset?.capability ?? model?.capability,
        preset,
        candidateID: review.id,
        candidateState: state,
      },
    );
  }

  for (const preset of presets) {
    if (!presetKeys.has(preset.key)) {
      add(preset.adapter, preset.provider, {
        id: preset.key,
        title: preset.name,
        upstream: preset.upstream,
        capability: preset.capability,
        preset,
      });
    }
  }

  const rank = (id: string) => {
    const index = preferredProviders.indexOf(id);
    return index === -1 ? preferredProviders.length : index;
  };
  return [...providers.values()].sort(
    (a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name),
  );
}

export function SetupModelCatalog({
  provider,
  searchRef,
  disabled,
  onSelect,
}: {
  provider: SetupProvider;
  searchRef: Ref<HTMLInputElement>;
  disabled: boolean;
  onSelect: (model: SetupModel) => void;
}) {
  const [category, setCategory] = useState("all");
  const models = provider.models.filter(
    ({ capability }) =>
      category === "all" || capability?.startsWith(`${category}.`),
  );
  return (
    <ItemGroup
      role="group"
      aria-label={`${provider.name} 的模型`}
      className="min-w-0"
    >
      <Toolbar className="flex-wrap justify-between">
        <ItemTitle role="heading" aria-level={3}>
          型号
        </ItemTitle>
        <Select
          value={category}
          onValueChange={setCategory}
          disabled={disabled}
        >
          <SelectTrigger aria-label="预设模型能力">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {modelCapabilityCategories.map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Toolbar>

      <Command
        label="搜索模型"
        className="min-w-0 gap-2 p-0 max-md:[&_[data-slot=input-group]]:min-h-11"
      >
        <CommandInput
          ref={searchRef}
          placeholder="搜索名称或型号"
          disabled={disabled}
        />
        <CommandList
          label="模型列表"
          className="max-h-[min(52dvh,24rem)] overscroll-contain"
        >
          <CommandEmpty className="p-0">
            <Empty className="py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Search aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>没有匹配的模型</EmptyTitle>
              </EmptyHeader>
            </Empty>
          </CommandEmpty>
          <CommandGroup>
            {models.map((model) => (
              <CommandItem
                key={model.id}
                value={model.id}
                keywords={[model.title, model.upstream]}
                disabled={disabled}
                onSelect={() => onSelect(model)}
                className="min-h-12"
              >
                <ItemContent className="min-w-0">
                  <ItemTitle className="block max-w-full truncate">
                    {model.title}
                  </ItemTitle>
                  {model.title !== model.upstream && (
                    <ItemDescription className="truncate">
                      {model.upstream}
                    </ItemDescription>
                  )}
                </ItemContent>
                {model.candidateState ? (
                  <Badge variant="secondary">
                    {model.candidateState === "active"
                      ? "可用"
                      : model.candidateState === "verifying"
                        ? "验证中"
                        : "待验证"}
                  </Badge>
                ) : model.preset?.quick_onboarding ? (
                  <Badge variant="outline">快速接入</Badge>
                ) : null}
                <ChevronRight aria-hidden="true" />
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </ItemGroup>
  );
}
