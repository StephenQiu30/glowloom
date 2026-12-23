"use client";

import { useId, useState } from "react";
import { AlertCircleIcon, SlidersHorizontalIcon } from "lucide-react";
import { registerCatalogTariff } from "@/api/aiGateway";
import { toast } from "@/components/feedback/notification";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type CustomTariffCapability = "chat" | "image" | "video";
type ImageBillingMode = "tokens" | "per_image";

const IMAGE_SIZES = [
  "1024x1024",
  "1536x1024",
  "1024x1536",
  "2048x2048",
  "2560x1440",
  "1440x2560",
] as const;
const VIDEO_RESOLUTIONS = ["480p", "720p", "1080p", "4k"] as const;

export function customTariffKind(
  model?: API.LogicalModel,
  route?: API.LogicalModelRoute,
): CustomTariffCapability | null {
  if (
    !model?.id ||
    !model.enabled ||
    !route?.id ||
    !route.enabled ||
    !route.channel_enabled ||
    !route.has_active_credential ||
    route.upstream_delisted ||
    route.can_review_text ||
    route.can_review_media
  ) {
    return null;
  }
  if (model.capability === "chat" && route.protocol === "openai_chat") {
    return "chat";
  }
  if (model.capability === "image") {
    return "image";
  }
  if (model.capability === "video") {
    return "video";
  }
  return null;
}

export function CustomCatalogTariffForm({
  model,
  route,
  onRegistered,
}: {
  model: API.LogicalModel;
  route: API.LogicalModelRoute;
  onRegistered: () => Promise<void> | void;
}) {
  const kind = customTariffKind(model, route);
  const idPrefix = useId();
  const defaultCNY =
    route.channel_preset_id === "volcengine_ark" ||
    route.channel_preset_id === "deepseek";
  const [currency, setCurrency] = useState<"USD" | "CNY">(() =>
    defaultCNY ? "CNY" : "USD",
  );
  const [imageBillingMode, setImageBillingMode] = useState<ImageBillingMode>(
    () => (defaultCNY ? "per_image" : "tokens"),
  );
  const [sourceURL, setSourceURL] = useState("");
  const [inputRate, setInputRate] = useState("");
  const [cachedRate, setCachedRate] = useState("");
  const [outputRate, setOutputRate] = useState("");
  const [contextTokens, setContextTokens] = useState("128000");
  const [maxOutputTokens, setMaxOutputTokens] = useState("16384");
  const [supportsStream, setSupportsStream] = useState(true);
  const [perImageRate, setPerImageRate] = useState("");
  const [imageSizes, setImageSizes] = useState<string[]>(() =>
    defaultCNY
      ? ["2048x2048", "2560x1440", "1440x2560"]
      : ["1024x1024", "1536x1024", "1024x1536"],
  );
  const [maxOutputs, setMaxOutputs] = useState("1");
  const [videoResolutions, setVideoResolutions] = useState<string[]>([
    "720p",
    "1080p",
  ]);
  const [minDuration, setMinDuration] = useState("4");
  const [maxDuration, setMaxDuration] = useState("12");
  const [videoRate, setVideoRate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!kind || !route.id) return null;

  const trimmedSource = sourceURL.trim();
  const sourceValid =
    trimmedSource === "" || trimmedSource.startsWith("https://");

  const canSubmit = (() => {
    if (busy || !sourceValid) return false;
    if (kind === "chat") {
      return (
        Number(inputRate) > 0 &&
        Number(cachedRate) > 0 &&
        Number(outputRate) > 0 &&
        Number(contextTokens) > 0 &&
        Number(maxOutputTokens) > 0 &&
        Number(maxOutputTokens) <= Number(contextTokens)
      );
    }
    if (kind === "image") {
      if (imageSizes.length === 0 || Number(maxOutputs) < 1) return false;
      return imageBillingMode === "tokens"
        ? Number(inputRate) > 0 && Number(outputRate) > 0
        : Number(perImageRate) > 0;
    }
    return (
      Number(videoRate) > 0 &&
      videoResolutions.length > 0 &&
      Number(minDuration) >= 1 &&
      Number(maxDuration) >= Number(minDuration)
    );
  })();

  async function handleSubmit() {
    if (!canSubmit || !route.id) return;
    setBusy(true);
    setError("");
    try {
      const result = await registerCatalogTariff({
        route_id: route.id,
        currency,
        ...(trimmedSource ? { source_url: trimmedSource } : {}),
        ...(kind === "chat"
          ? {
              input_rate: inputRate.trim(),
              cached_rate: cachedRate.trim(),
              output_rate: outputRate.trim(),
              context_tokens: Number(contextTokens),
              max_output_tokens: Number(maxOutputTokens),
              supports_stream: supportsStream,
            }
          : kind === "image"
            ? {
                image_sizes: imageSizes,
                max_outputs: Number(maxOutputs),
                ...(imageBillingMode === "tokens"
                  ? {
                      input_rate: inputRate.trim(),
                      output_rate: outputRate.trim(),
                    }
                  : {
                      per_image_rate: perImageRate.trim(),
                    }),
              }
            : {
                video_resolutions: videoResolutions,
                min_duration: Number(minDuration),
                max_duration: Number(maxDuration),
                video_rate: videoRate.trim(),
              }),
      });
      if (!result?.reference_id) throw new Error("保存失败");
      toast.success("模型规格与计费已保存，请试算并启用");
      await onRegistered();
    } catch {
      setError("保存失败，请检查规格参数与单价数值。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card size="sm" className="bg-muted/30">
      <CardHeader>
        <CardTitle>填写模型规格与计费</CardTitle>
        <CardDescription>
          当前无内置计费预设。按模型能力填写规格与采购基准价后即可直接试算积分并启用。
        </CardDescription>
        <CardAction>
          <Badge variant="outline">
            {kind === "chat"
              ? "对话模型"
              : kind === "image"
                ? "图像模型"
                : "视频模型"}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <FieldSet disabled={busy}>
          <FieldGroup className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${idPrefix}-currency`}>采购币种</FieldLabel>
              <Select
                value={currency}
                onValueChange={(v) => setCurrency(v as "USD" | "CNY")}
              >
                <SelectTrigger id={`${idPrefix}-currency`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="USD">美元（USD）</SelectItem>
                    <SelectItem value="CNY">人民币（CNY）</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            {kind === "chat" && (
              <>
                <Field
                  orientation="horizontal"
                  className="rounded-lg border px-3 py-2"
                >
                  <FieldContent>
                    <FieldLabel htmlFor={`${idPrefix}-stream`}>
                      流式输出
                    </FieldLabel>
                    <FieldDescription className="text-xs">
                      允许 SSE 流式返回
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id={`${idPrefix}-stream`}
                    checked={supportsStream}
                    onCheckedChange={setSupportsStream}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-context`}>
                    上下文长度（Token）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-context`}
                    type="number"
                    min={1}
                    step={1}
                    value={contextTokens}
                    onChange={(e) => {
                      setContextTokens(e.target.value);
                      setError("");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-max-output`}>
                    最大输出长度（Token）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-max-output`}
                    type="number"
                    min={1}
                    step={1}
                    value={maxOutputTokens}
                    onChange={(e) => {
                      setMaxOutputTokens(e.target.value);
                      setError("");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-input`}>
                    普通输入单价（{currency} / 百万 Token）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-input`}
                    type="number"
                    min="0.000001"
                    step="any"
                    value={inputRate}
                    onChange={(e) => {
                      setInputRate(e.target.value);
                      setError("");
                    }}
                    placeholder="如 2.5"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-cached`}>
                    缓存命中单价（{currency} / 百万 Token）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-cached`}
                    type="number"
                    min="0.000001"
                    step="any"
                    value={cachedRate}
                    onChange={(e) => {
                      setCachedRate(e.target.value);
                      setError("");
                    }}
                    placeholder="如 1.25"
                  />
                </Field>
                <Field className="col-span-full">
                  <FieldLabel htmlFor={`${idPrefix}-output`}>
                    输出单价（{currency} / 百万 Token）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-output`}
                    type="number"
                    min="0.000001"
                    step="any"
                    value={outputRate}
                    onChange={(e) => {
                      setOutputRate(e.target.value);
                      setError("");
                    }}
                    placeholder="如 10"
                  />
                </Field>
              </>
            )}

            {kind === "image" && (
              <>
                <Field>
                  <FieldTitle id={`${idPrefix}-img-mode-label`}>
                    计费方式
                  </FieldTitle>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    spacing={2}
                    aria-labelledby={`${idPrefix}-img-mode-label`}
                    value={imageBillingMode}
                    onValueChange={(next) => {
                      if (next === "tokens" || next === "per_image") {
                        setImageBillingMode(next);
                        setError("");
                      }
                    }}
                  >
                    <ToggleGroupItem value="tokens">
                      按 Token 计价
                    </ToggleGroupItem>
                    <ToggleGroupItem value="per_image">
                      按张计价
                    </ToggleGroupItem>
                  </ToggleGroup>
                </Field>
                <Field className="col-span-full">
                  <FieldTitle id={`${idPrefix}-sizes-label`}>
                    支持输出尺寸
                  </FieldTitle>
                  <ToggleGroup
                    type="multiple"
                    variant="outline"
                    spacing={2}
                    className="flex-wrap"
                    aria-labelledby={`${idPrefix}-sizes-label`}
                    value={imageSizes}
                    onValueChange={(next) => {
                      if (next.length > 0) setImageSizes(next);
                    }}
                  >
                    {IMAGE_SIZES.map((size) => (
                      <ToggleGroupItem key={size} value={size}>
                        {size}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-max-outputs`}>
                    单次最大输出张数
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-max-outputs`}
                    type="number"
                    min={1}
                    max={8}
                    step={1}
                    value={maxOutputs}
                    onChange={(e) => {
                      setMaxOutputs(e.target.value);
                      setError("");
                    }}
                  />
                </Field>
                {imageBillingMode === "tokens" ? (
                  <>
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-img-input`}>
                        文本输入单价（{currency} / 百万 Token）
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-img-input`}
                        type="number"
                        min="0.000001"
                        step="any"
                        value={inputRate}
                        onChange={(e) => {
                          setInputRate(e.target.value);
                          setError("");
                        }}
                        placeholder="如 5"
                      />
                    </Field>
                    <Field className="col-span-full">
                      <FieldLabel htmlFor={`${idPrefix}-img-output`}>
                        图像输出单价（{currency} / 百万 Token）
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-img-output`}
                        type="number"
                        min="0.000001"
                        step="any"
                        value={outputRate}
                        onChange={(e) => {
                          setOutputRate(e.target.value);
                          setError("");
                        }}
                        placeholder="如 30"
                      />
                    </Field>
                  </>
                ) : (
                  <Field>
                    <FieldLabel htmlFor={`${idPrefix}-per-image`}>
                      单张生成基准价（{currency} / 张）
                    </FieldLabel>
                    <Input
                      id={`${idPrefix}-per-image`}
                      type="number"
                      min="0.000001"
                      step="any"
                      value={perImageRate}
                      onChange={(e) => {
                        setPerImageRate(e.target.value);
                        setError("");
                      }}
                      placeholder="如 0.25"
                    />
                  </Field>
                )}
              </>
            )}

            {kind === "video" && (
              <>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-video-rate`}>
                    视频单价（{currency} / 百万视频 Token）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-video-rate`}
                    type="number"
                    min="0.000001"
                    step="any"
                    value={videoRate}
                    onChange={(e) => {
                      setVideoRate(e.target.value);
                      setError("");
                    }}
                    placeholder="如 15"
                  />
                </Field>
                <Field className="col-span-full">
                  <FieldTitle id={`${idPrefix}-res-label`}>
                    支持分辨率
                  </FieldTitle>
                  <ToggleGroup
                    type="multiple"
                    variant="outline"
                    spacing={2}
                    aria-labelledby={`${idPrefix}-res-label`}
                    value={videoResolutions}
                    onValueChange={(next) => {
                      if (next.length > 0) setVideoResolutions(next);
                    }}
                  >
                    {VIDEO_RESOLUTIONS.map((res) => (
                      <ToggleGroupItem key={res} value={res}>
                        {res}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-min-dur`}>
                    最小时长（秒）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-min-dur`}
                    type="number"
                    min={1}
                    max={30}
                    step={1}
                    value={minDuration}
                    onChange={(e) => {
                      setMinDuration(e.target.value);
                      setError("");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${idPrefix}-max-dur`}>
                    最大时长（秒）
                  </FieldLabel>
                  <Input
                    id={`${idPrefix}-max-dur`}
                    type="number"
                    min={1}
                    max={30}
                    step={1}
                    value={maxDuration}
                    onChange={(e) => {
                      setMaxDuration(e.target.value);
                      setError("");
                    }}
                  />
                </Field>
              </>
            )}

            <Field
              className="col-span-full"
              data-invalid={!sourceValid || undefined}
            >
              <FieldLabel htmlFor={`${idPrefix}-source`}>
                参考价目链接（可选）
              </FieldLabel>
              <Input
                id={`${idPrefix}-source`}
                type="url"
                aria-invalid={!sourceValid || undefined}
                value={sourceURL}
                onChange={(e) => {
                  setSourceURL(e.target.value);
                  setError("");
                }}
                placeholder="留空默认使用渠道接口地址"
              />
            </Field>
          </FieldGroup>
        </FieldSet>

        {error && (
          <Alert variant="destructive">
            <AlertCircleIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="flex justify-end">
          <Button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {busy ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SlidersHorizontalIcon data-icon="inline-start" />
            )}
            {busy ? "保存中…" : "保存规格并进入试算"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
