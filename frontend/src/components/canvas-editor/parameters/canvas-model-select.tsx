"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useId, useRef, useState } from "react";
import useSWR from "swr";
import { RefreshCw } from "lucide-react";
import { RequestError } from "@/lib/request";
import { readCanvasModels } from "./canvas-model-catalog";
import { accountScope } from "@/components/canvas/runtime/store/account-slice";
import { useAccount } from "@/components/canvas/runtime/components/account/account-provider";
import {
  notifyError,
  useErrorNotification,
} from "@/components/canvas/runtime/components/feedback/error-notification";
import {
  Select,
  SelectValue,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import {
  ModelSelectList,
  ModelSelectOption,
} from "@/components/generation/model-picker";
import { modelOptionLabel } from "@/components/canvas/runtime/components/generation/model/model-option";
import { modelBrand } from "@/components/providers/model-brand";
import { Spinner } from "@/components/ui/spinner";

type Selection = NonNullable<
  CanvasContract.CanvasNodeParametersDTO["modelSelection"]
>;

/** Directory reads only affect the choices; saved bindings remain editable offline. */
export function CanvasModelSelect({
  type,
  projectId,
  selected,
  onSelect,
}: {
  type: string;
  projectId?: string;
  selected?: Selection;
  onSelect: (selection: Selection) => void;
}) {
  const statusId = useId();
  const { account, ready, signingOut, refresh } = useAccount();
  const [refreshing, setRefreshing] = useState(false);
  const accountKey = accountScope(account);
  const scope = projectId ? `${accountKey}/${projectId}` : accountKey;
  const identity = useRef<string | null>(scope);
  useEffect(() => {
    identity.current = scope;
    return () => {
      identity.current = null;
    };
  }, [scope]);
  const enabled = ready && !!account && !signingOut;
  const catalog = useSWR(
    enabled ? ["canvas-node-models", scope, type] : null,
    () =>
      readCanvasModels(
        projectId,
        type === "image" || type === "video" ? type : "text",
      ),
    { shouldRetryOnError: false, revalidateOnFocus: false },
  );
  const denied =
    catalog.error instanceof RequestError && catalog.error.status === 403;
  useErrorNotification(denied ? undefined : catalog.error, "模型读取失败");
  const rows = catalog.error
    ? []
    : (catalog.data ?? []).filter(
        (row) => row.connectionId != null && row.modelId,
      );
  const first = rows[0];
  useEffect(() => {
    if (enabled && !selected && first?.connectionId != null && first.modelId)
      onSelect({ connectionId: first.connectionId, modelId: first.modelId });
  }, [enabled, selected, first?.connectionId, first?.modelId, onSelect]);
  const value = selected ? `${selected.connectionId}:${selected.modelId}` : "";
  const missing = selected && !rows.some((row) => modelKey(row) === value);
  const pending = catalog.isLoading || catalog.isValidating || refreshing;
  const status = pending
    ? "正在读取模型"
    : denied
      ? "暂无此类模型的生成权限"
      : catalog.error
        ? "模型读取失败，请重试"
        : "暂无可用模型";
  const showStatus = enabled && (pending || !rows.length);

  async function retry() {
    setRefreshing(true);
    try {
      if (denied) {
        const session = await refresh();
        if (!session) throw new Error("暂时无法读取权限，请稍后重试");
        // The new account scope owns its own request; never revalidate the old one.
        if (accountScope(session.account ?? null) !== accountKey) return;
      }
      if (identity.current === scope)
        await catalog.mutate(undefined, {
          revalidate: true,
          populateCache: false,
          // The SWR error state owns the notification, including failed retries.
          throwOnError: false,
        });
    } catch (error) {
      if (identity.current === scope) notifyError(error, "模型读取失败");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="flex max-w-full min-w-0 items-center gap-1">
      <Select
        disabled={!enabled}
        value={value}
        onValueChange={(next) => {
          if (next === "refresh-models") {
            void retry();
            return;
          }
          const model = rows.find((row) => modelKey(row) === next);
          if (model?.connectionId != null && model.modelId)
            onSelect({
              connectionId: model.connectionId,
              modelId: model.modelId,
            });
        }}
      >
        <SelectTrigger
          aria-label="生成模型"
          data-model-picker-trigger=""
          aria-describedby={showStatus ? statusId : undefined}
          title={showStatus ? status : undefined}
          size="default"
          data-size="toolbar"
          className="max-w-64 min-w-0 flex-1 rounded-lg text-sm"
        >
          {pending && (
            <Spinner
              role="presentation"
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          )}
          <SelectValue placeholder={showStatus ? status : "选择模型"} />
        </SelectTrigger>
        <ModelSelectList compact>
          {missing && (
            <SelectItem value={value} disabled>
              已保存的模型
            </SelectItem>
          )}
          {rows
            .filter((row) => row.connectionId != null && row.modelId)
            .map((row) => (
              <ModelSelectOption
                key={modelKey(row)}
                value={modelKey(row)}
                name={modelOptionLabel(row, rows)}
                providerAdapterKey={modelBrand(row.modelId)}
              />
            ))}
          {!rows.length && (
            <SelectItem value="unavailable" disabled>
              {status}
            </SelectItem>
          )}
          {enabled && (catalog.error || catalog.data?.length === 0) && (
            <SelectItem
              value="refresh-models"
              disabled={refreshing || catalog.isValidating}
            >
              <RefreshCw aria-hidden="true" />
              重新读取模型
            </SelectItem>
          )}
        </ModelSelectList>
      </Select>
      {showStatus && (
        <Typeset id={statusId} role="status" className="sr-only">
          {status}
        </Typeset>
      )}
    </div>
  );
}

function modelKey(model: CanvasContract.ModelExecutionVO) {
  return `${model.connectionId}:${model.modelId}`;
}
