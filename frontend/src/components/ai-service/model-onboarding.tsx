"use client";

import { useRef, useState } from "react";
import { ArrowLeft, Settings2 } from "lucide-react";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";

import {
  prepareQuickOnboarding,
  type AiServiceConfiguration,
  type FirstModelDraft,
  type OnboardingReview,
} from "@/lib/ai-service-admin";
import {
  providerOption,
  SetupSelectField,
  type RunMutation,
} from "./admin-fields";
import { SupplierAccountForm } from "./supplier-account-form";
import { ModelSettings, RouteForm } from "./admin-forms";
import { OnboardingPanel } from "./onboarding-verification";
import {
  SetupModelCatalog,
  setupProviders,
  type SetupModel,
} from "./onboarding-catalog";

export type ModelOnboarding = {
  existing?: boolean;
  modelID?: string;
  providerID?: string;
  presetKey?: string;
};

const customProvider = "__custom";

function reusableCandidate(choice: SetupModel | undefined) {
  return choice?.preset?.quick_onboarding &&
    choice.candidateState === "prepared"
    ? undefined
    : choice?.candidateID;
}

export function ModelOnboardingDialog({
  setup,
  configuration,
  scope,
  busy,
  error,
  run,
  refresh,
  allowExistingModel,
  onDirty,
  onChangeRequest,
  onClose,
  restoreFocus,
}: {
  setup: ModelOnboarding;
  configuration: AiServiceConfiguration;
  scope?: string;
  busy: boolean;
  error: string;
  run: RunMutation;
  refresh: () => void;
  allowExistingModel: boolean;
  onDirty: (dirty: boolean) => void;
  onChangeRequest: (action: () => void) => void;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const providers = setupProviders(configuration, scope);
  const [providerID, setProviderID] = useState(
    setup.providerID === "custom"
      ? customProvider
      : (setup.providerID ?? providers[0]?.id ?? customProvider),
  );
  const [individual, setIndividual] = useState(false);
  const [existing, setExisting] = useState(Boolean(setup.existing));
  const [modelID, setModelID] = useState(setup.modelID);
  const [firstModel, setFirstModel] = useState<FirstModelDraft>();
  const accountSetup = (id?: string) =>
    Boolean(
      configuration.supplier_accounts &&
      configuration.key_endpoints?.some((endpoint) => endpoint.provider === id),
    );
  const [selected, setSelected] = useState(() =>
    accountSetup(setup.providerID)
      ? undefined
      : providers
          .find(({ id }) => id === setup.providerID)
          ?.models.find(
            ({ preset }) =>
              preset?.key === setup.presetKey && setup.presetKey !== undefined,
          ),
  );
  const [candidate, setCandidate] = useState<
    { id: string; initial?: OnboardingReview } | undefined
  >(() => {
    const id = reusableCandidate(selected);
    return id ? { id } : undefined;
  });
  const provider = providers.find(({ id }) => id === providerID);
  const activeProvider = provider?.id ?? customProvider;
  const model = configuration.models.find(
    ({ model }) => model.id === modelID,
  )?.model;
  const modelSearch = useRef<HTMLInputElement>(null);
  const modelHeading = useRef<HTMLDivElement>(null);
  const routeHeading = useRef<HTMLDivElement>(null);
  const verificationHeading = useRef<HTMLHeadingElement>(null);
  const catalogLocked = busy || Boolean(modelID || firstModel);

  function showCandidate(id: string, initial?: OnboardingReview) {
    onDirty(false);
    setFirstModel(undefined);
    setCandidate({ id, initial });
    requestAnimationFrame(() => verificationHeading.current?.focus());
  }

  function resetSelection() {
    setFirstModel(undefined);
    setSelected(undefined);
    setCandidate(undefined);
  }

  function chooseProvider(id: string) {
    if (id === activeProvider || catalogLocked) return;
    onChangeRequest(() => {
      resetSelection();
      setIndividual(false);
      setProviderID(id);
    });
  }

  function preparePreset(choice: SetupModel) {
    if (!choice.preset?.quick_onboarding) return;
    const key = choice.preset.key;
    void run(async () => {
      const review = await prepareQuickOnboarding({ preset_key: key }, scope);
      showCandidate(review.id, review);
    }, "");
  }

  function chooseModel(choice: SetupModel) {
    if (catalogLocked || choice.id === selected?.id) return;
    onChangeRequest(() => {
      setSelected(choice);
      setCandidate(undefined);
      const existingCandidate = reusableCandidate(choice);
      if (existingCandidate) {
        showCandidate(existingCandidate);
      } else if (choice.preset?.quick_onboarding) {
        preparePreset(choice);
      } else {
        requestAnimationFrame(() => modelHeading.current?.focus());
      }
    });
  }

  const needsModel =
    !existing &&
    (!provider ||
      (selected?.preset &&
        !selected.preset.quick_onboarding &&
        !selected.candidateID));
  function returnToCatalog() {
    onChangeRequest(() => {
      resetSelection();
      requestAnimationFrame(() => modelSearch.current?.focus());
    });
  }

  const configurationPanel = (
    <>
      {error && (
        <Alert variant="destructive" className="sr-only">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {needsModel && !candidate && (
        <section
          aria-labelledby="gateway-setup-model"
          className="flex flex-col gap-4"
          onChangeCapture={() => onDirty(true)}
        >
          <ItemTitle
            id="gateway-setup-model"
            ref={modelHeading}
            tabIndex={-1}
            role="heading"
            aria-level={3}
          >
            {selected ? "销售配置" : "自定义模型"}
          </ItemTitle>
          {firstModel && (
            <Button
              type="button"
              variant="outline"
              className="w-fit"
              disabled={busy}
              onClick={() => setFirstModel(undefined)}
            >
              返回价格配置
            </Button>
          )}
          <div hidden={Boolean(firstModel)}>
            <ModelSettings
              key={selected?.id ?? customProvider}
              preset={selected?.preset}
              driver={configuration.media_drivers.find(
                ({ key }) => key === selected?.preset?.adapter,
              )}
              busy={busy}
              run={run}
              onPrepared={(draft) => {
                onDirty(true);
                setFirstModel(draft);
                requestAnimationFrame(() => routeHeading.current?.focus());
              }}
            />
          </div>
        </section>
      )}
      {!candidate && (existing || firstModel || modelID) && (
        <section
          aria-labelledby="gateway-setup-route"
          className="flex flex-col gap-4"
          onChangeCapture={() => onDirty(true)}
        >
          <ItemTitle
            id="gateway-setup-route"
            ref={routeHeading}
            tabIndex={-1}
            role="heading"
            aria-level={3}
          >
            供应商渠道
          </ItemTitle>
          {setup.existing && model && (
            <ItemDescription>{model.name}</ItemDescription>
          )}
          {(existing || firstModel || model) && (
            <RouteForm
              configuration={configuration}
              busy={busy}
              run={run}
              initialModelID={modelID}
              firstModel={firstModel}
              fixedModel={Boolean(modelID || firstModel)}
              defaultScope={scope}
              onPrepared={(review) => showCandidate(review.id, review)}
            />
          )}
        </section>
      )}
      {selected?.preset?.quick_onboarding &&
        !candidate &&
        (busy ? (
          <ItemDescription role="status">正在读取验证预算…</ItemDescription>
        ) : (
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            onClick={() => preparePreset(selected)}
          >
            读取验证预算
          </Button>
        ))}
      {candidate && (
        <OnboardingPanel
          key={candidate.id}
          id={candidate.id}
          initial={candidate.initial}
          models={configuration.models}
          headingRef={verificationHeading}
          run={run}
          busy={busy}
          refreshConfiguration={refresh}
          onKeyDirty={onDirty}
          retryRoute={(id) => {
            onDirty(false);
            resetSelection();
            setExisting(true);
            setModelID(id);
            requestAnimationFrame(() => routeHeading.current?.focus());
          }}
        />
      )}
    </>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{setup.existing ? "配置渠道" : "新增接入"}</DialogTitle>
          <DialogDescription className="sr-only">
            选择供应商和模型预设，填写 API Key 或复用已有账号。
          </DialogDescription>
          {allowExistingModel &&
            !setup.existing &&
            !modelID &&
            !firstModel &&
            !candidate && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-2 w-fit max-md:min-h-11"
                disabled={busy}
                onClick={() =>
                  onChangeRequest(() => {
                    resetSelection();
                    setExisting(!existing);
                  })
                }
              >
                {existing ? "配置新模型" : "使用已有模型"}
              </Button>
            )}
        </DialogHeader>

        {existing ? (
          <div className="min-w-0">{configurationPanel}</div>
        ) : (
          <div className="flex min-w-0 flex-col gap-5">
            <SetupSelectField
              label="供应商"
              value={activeProvider}
              disabled={catalogLocked}
              onValueChange={chooseProvider}
              options={[
                ...providers.map(({ id, name }) =>
                  providerOption(id, name, id),
                ),
                [
                  customProvider,
                  "自定义接入",
                  { icon: <Settings2 aria-hidden="true" /> },
                ],
              ]}
            />
            {provider &&
              !selected &&
              !modelID &&
              (accountSetup(provider.id) && !individual ? (
                <SupplierAccountForm
                  key={provider.id}
                  initialPreset={
                    setup.providerID === provider.id
                      ? setup.presetKey
                      : undefined
                  }
                  provider={provider}
                  configuration={configuration}
                  busy={busy}
                  run={run}
                  onDirty={onDirty}
                  onCancel={onClose}
                  onIndividual={() =>
                    onChangeRequest(() => setIndividual(true))
                  }
                />
              ) : (
                <SetupModelCatalog
                  key={provider.id}
                  provider={provider}
                  searchRef={modelSearch}
                  disabled={catalogLocked}
                  onSelect={chooseModel}
                />
              ))}
            {selected && (
              <Item className="min-w-0 px-0 py-0">
                <ItemContent className="min-w-0">
                  <ItemTitle
                    title={selected.upstream}
                    role="heading"
                    aria-level={3}
                    className="wrap-anywhere"
                  >
                    <ProviderLogo adapterKey={activeProvider} iconOnly />
                    {selected.title}
                  </ItemTitle>
                </ItemContent>
                {!modelID && (
                  <ItemActions>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      className="shrink-0 max-md:min-h-11"
                      onClick={returnToCatalog}
                    >
                      <ArrowLeft data-icon="inline-start" />
                      更换型号
                    </Button>
                  </ItemActions>
                )}
              </Item>
            )}
            {configurationPanel}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
