"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { createEvalSuite, updateEvalSuite } from "@/api/agentGovernance";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldSet,
  FieldLabel,
  FieldLegend,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  ActiveSwitch,
  date,
  InputProblem,
  SaveForm,
  TextField,
  objectInput,
  value,
} from "./common";
import { JsonField, Slug } from "./eval-dataset-forms";

export function SuiteForm({
  suite,
  datasetId,
  graders,
  runs,
  done,
}: {
  suite?: API.EvalSuiteView;
  datasetId: string;
  graders: API.RegisteredGraderInfo[];
  runs: API.EvalRunView[];
  done: () => void;
}) {
  const [enabled, setEnabled] = useState(
    () => new Set(suite?.graders.map((spec) => spec.id)),
  );
  const baselines = runs.filter(
    (r) =>
      r.suiteId === suite?.id &&
      (r.status === "passed" || r.status === "failed"),
  );
  const config = suite?.judgeConfig;
  const unknown =
    suite?.graders.filter(
      (g) => !graders.some((option) => option.id === g.id),
    ) ?? [];
  return (
    <SaveForm
      done={done}
      submitLabel="保存套件"
      save={(form) => {
        const selected = graders
          .filter((g) => enabled.has(g.id))
          .map(({ id }) => {
            const original = suite?.graders.find((def) => def.id === id);
            return {
              ...original,
              id,
              weight: Number(value(form, "weight-" + id)),
            };
          });
        if (!selected.length) throw new InputProblem("请至少选择一个评分器");
        const thresholds: Record<string, number> = {};
        for (const [key, n] of Object.entries(
          objectInput(form, "thresholds", "阈值"),
        )) {
          if (
            !key.trim() ||
            typeof n !== "number" ||
            !Number.isFinite(n) ||
            ["__proto__", "constructor", "prototype"].includes(key)
          )
            throw new InputProblem("阈值应为指标名称和数值");
          thresholds[key] = n;
        }
        const fields = {
          name: value(form, "name"),
          description: value(form, "description"),
          active: form.has("active"),
          graders: selected,
          thresholds,
          judgeConfig: {
            ...config,
            concurrency: Number(value(form, "workers")),
            maxTokensBudget: Number(value(form, "budget")),
            temperature: config?.temperature ?? 0,
          },
        };
        return suite
          ? updateEvalSuite(
              { id: suite.id },
              {
                ...fields,
                updatedAt: suite.updatedAt,
                baselineRunId: value(form, "baseline") || null,
              },
            )
          : createEvalSuite({
              ...fields,
              datasetId,
              slug: value(form, "slug"),
            });
      }}
    >
      <TextField
        label="套件名称"
        name="name"
        maxLength={120}
        required
        defaultValue={suite?.name}
      />
      {!suite && <Slug />}
      <TextField
        label="说明"
        name="description"
        maxLength={1000}
        defaultValue={suite?.description}
      />
      {unknown.length > 0 && (
        <Typeset variant="body" role="alert">
          保存后将移除不可用的评分器 {unknown.map((g) => g.id).join("、")}
        </Typeset>
      )}
      <FieldSet className="space-y-3">
        <FieldLegend className="text-sm font-medium">评分器和权重</FieldLegend>
        {graders.map((g) => (
          <div className="flex items-center gap-2" key={g.id}>
            <Checkbox
              id={g.id}
              checked={enabled.has(g.id)}
              onCheckedChange={(checked) =>
                setEnabled((current) => {
                  const next = new Set(current);
                  if (checked) next.add(g.id);
                  else next.delete(g.id);
                  return next;
                })
              }
            />
            <FieldLabel className="flex-1 break-all" htmlFor={g.id}>
              {g.description || g.id}
            </FieldLabel>
            {enabled.has(g.id) && (
              <div className="w-24">
                <Input
                  required
                  name={"weight-" + g.id}
                  aria-label={g.id + " 权重"}
                  type="number"
                  min={0.001}
                  max={10}
                  step="any"
                  defaultValue={
                    suite?.graders.find((x) => x.id === g.id)?.weight ?? 1
                  }
                />
              </div>
            )}
          </div>
        ))}
      </FieldSet>
      <JsonField
        name="thresholds"
        label="通过阈值"
        initial={suite?.thresholds ?? { pass_rate: 1 }}
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          name="workers"
          label="最大并发"
          type="number"
          required
          min={1}
          max={8}
          defaultValue={config?.concurrency ?? 3}
        />
        <TextField
          name="budget"
          label="评判 Token 上限"
          type="number"
          required
          min={1000}
          max={500000}
          defaultValue={config?.maxTokensBudget ?? 50000}
        />
      </div>
      {suite && (
        <Field>
          <FieldLabel htmlFor="baseline">基线记录</FieldLabel>
          <NativeSelect
            id="baseline"
            name="baseline"
            defaultValue={suite.baselineRunId ?? ""}
          >
            <NativeSelectOption value="">不对比</NativeSelectOption>
            {suite.baselineRunId &&
              !baselines.some((run) => run.id === suite.baselineRunId) && (
                <NativeSelectOption value={suite.baselineRunId}>
                  保留原基线
                </NativeSelectOption>
              )}
            {baselines.map((run) => (
              <NativeSelectOption key={run.id} value={run.id}>
                {date(run.createdAt)} · {run.id.slice(0, 8)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
      <ActiveSwitch initial={suite?.active ?? true} />
    </SaveForm>
  );
}
