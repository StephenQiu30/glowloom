import { useId, useRef, useState } from "react";
import useSWR from "swr";
import {
  getAgentReminderSettings,
  saveAgentReminderSettings,
} from "@/api/agent";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { readErrorMessage } from "@/lib/read-error";

export function DramaAgentSettings({ actorID }: { actorID: string }) {
  return (
    <DialogContent
      showCloseButton={false}
      className="max-h-dialog overflow-y-auto sm:max-w-lg"
    >
      <DialogHeader className="pr-10">
        <DialogTitle>Agent 设置</DialogTitle>
        <DialogDescription>积分提醒设置仅对当前账号生效。</DialogDescription>
      </DialogHeader>
      <DialogClose asChild>
        <IconAction className="absolute top-2 right-2" label="关闭" icon={X} />
      </DialogClose>
      <ReminderSettings actorID={actorID} />
    </DialogContent>
  );
}

function ReminderSettings({ actorID }: { actorID: string }) {
  const videoReminder = useId();
  const modelConfirmation = useId();
  const thresholdMode = useId();
  const noReminder = useId();
  const thresholdInput = useId();
  const { data, error, mutate } = useSWR(
    ["agent-reminder-settings", actorID],
    () => getAgentReminderSettings(),
  );
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [threshold, setThreshold] = useState<string>();
  async function save(patch: Partial<API.ReminderSettingsUpdate>) {
    if (!data || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setFeedback("");
    try {
      const result = await saveAgentReminderSettings({
        reference_video: data.reference_video ?? false,
        model_change: data.model_change ?? false,
        credit_mode: data.credit_mode ?? "",
        credit_threshold: data.credit_threshold ?? 0,
        revision: data.revision ?? 0,
        ...patch,
      });
      await mutate(result, false);
    } catch (cause) {
      setFeedback(readErrorMessage(cause));
      await mutate();
    } finally {
      setThreshold(undefined);
      inFlight.current = false;
      setSaving(false);
    }
  }
  function saveThreshold() {
    if (threshold === undefined || saving) return;
    const value = Number(threshold);
    if (!/^\d+$/.test(threshold) || value < 1 || value > 2147483647) {
      setFeedback("积分提醒阈值须为有效的正整数。");
      return;
    }
    if (value !== data?.credit_threshold)
      void save({ credit_threshold: value });
  }
  return (
    <Card size="sm" className="gap-4 p-4">
      <h3 className="font-medium">积分提醒</h3>
      {error ? (
        <div className="flex items-center justify-between gap-2">
          <p role="alert">{readErrorMessage(error)}</p>
          <Button variant="secondary" size="sm" onClick={() => void mutate()}>
            重试
          </Button>
        </div>
      ) : !data ? (
        <p role="status" className="text-muted-foreground">
          正在读取设置…
        </p>
      ) : (
        <>
          <Field orientation="horizontal">
            <FieldLabel htmlFor={videoReminder}>参考视频提醒</FieldLabel>
            <Switch
              id={videoReminder}
              checked={data.reference_video ?? false}
              disabled={saving}
              onCheckedChange={(reference_video) =>
                void save({ reference_video })
              }
            />
          </Field>
          <Field orientation="horizontal">
            <FieldLabel htmlFor={modelConfirmation}>模型切换确认</FieldLabel>
            <Switch
              id={modelConfirmation}
              checked={data.model_change ?? false}
              disabled={saving}
              onCheckedChange={(model_change) => void save({ model_change })}
            />
          </Field>
          <RadioGroup
            aria-label="积分提醒方式"
            value={data.credit_mode ?? ""}
            disabled={saving}
            onValueChange={(credit_mode) => void save({ credit_mode })}
          >
            <Field orientation="horizontal">
              <RadioGroupItem id={thresholdMode} value="threshold" />
              <FieldLabel htmlFor={thresholdMode}>
                达到积分阈值时提醒
              </FieldLabel>
            </Field>
            {data.credit_mode === "threshold" && (
              <Field orientation="horizontal" className="pl-6">
                <FieldLabel htmlFor={thresholdInput}>积分提醒阈值</FieldLabel>
                <Input
                  id={thresholdInput}
                  className="w-24"
                  inputMode="numeric"
                  value={threshold ?? data.credit_threshold ?? ""}
                  disabled={saving}
                  onChange={(event) => setThreshold(event.target.value)}
                  onBlur={saveThreshold}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                  }}
                />
              </Field>
            )}
            <Field orientation="horizontal">
              <RadioGroupItem id={noReminder} value="off" />
              <FieldLabel htmlFor={noReminder}>消耗积分前不提醒</FieldLabel>
            </Field>
          </RadioGroup>
          {feedback && (
            <p role="alert" className="text-destructive">
              {feedback}
            </p>
          )}
        </>
      )}
    </Card>
  );
}
