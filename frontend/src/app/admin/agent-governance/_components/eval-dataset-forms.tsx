"use client";
import { Typeset } from "@/components/ui/typeset";
import { useId } from "react";
import {
  captureEvalRun,
  createEvalCase,
  createEvalDataset,
  updateEvalCase,
  updateEvalDataset,
} from "@/api/agentGovernance";
import { isProjectID } from "@/components/projects/project";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  ActiveSwitch,
  InputProblem,
  SaveForm,
  TextField,
  objectInput,
  value,
} from "./common";

type FormProps = { done: () => void };
export function DatasetForm({
  dataset,
  done,
  select,
}: FormProps & {
  dataset?: API.EvalDatasetView;
  select: (id: string) => void;
}) {
  return (
    <SaveForm
      done={done}
      submitLabel="保存数据集"
      save={async (form) => {
        const fields = {
          name: value(form, "name"),
          description: value(form, "description"),
          active: form.has("active"),
        };
        if (dataset)
          return updateEvalDataset(
            { id: dataset.id },
            { ...fields, version: dataset.version },
          );
        const created = await createEvalDataset({
          ...fields,
          slug: value(form, "slug"),
          domain: value(form, "domain") as API.CreateEvalDatasetInput["domain"],
        });
        select(created.id);
      }}
    >
      <TextField
        label="数据集名称"
        required
        maxLength={120}
        name="name"
        defaultValue={dataset?.name}
      />
      {!dataset && (
        <>
          <Slug />
          <Field>
            <FieldLabel htmlFor="domain">类型</FieldLabel>
            <NativeSelect id="domain" name="domain" defaultValue="e2e">
              <NativeSelectOption value="e2e">端到端</NativeSelectOption>
              <NativeSelectOption value="routing">路由</NativeSelectOption>
              <NativeSelectOption value="hitl">人工介入</NativeSelectOption>
            </NativeSelect>
          </Field>
        </>
      )}
      <TextField
        label="说明"
        name="description"
        maxLength={1000}
        defaultValue={dataset?.description}
      />
      <ActiveSwitch initial={dataset?.active ?? true} />
    </SaveForm>
  );
}

export function Slug() {
  return (
    <TextField
      label="唯一标识"
      name="slug"
      required
      pattern={"[a-z0-9\\-]{2,80}"}
      placeholder="小写字母、数字、短横线"
    />
  );
}
export function JsonField({
  label,
  name,
  initial,
}: {
  label: string;
  name: string;
  initial: unknown;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}（JSON）</FieldLabel>
      <Textarea
        required
        id={id}
        name={name}
        defaultValue={JSON.stringify(initial ?? {}, null, 2)}
        className="max-h-56 font-mono text-xs"
        spellCheck={false}
      />
    </Field>
  );
}

export function CaseForm({
  datasetId,
  sample,
  done,
}: FormProps & { datasetId: string; sample?: API.EvalCaseView }) {
  const captured = sample?.sourceType === "captured_from_run";
  return (
    <SaveForm
      done={done}
      submitLabel={captured ? "创建审核副本" : "保存用例"}
      save={(form) => {
        const fields = {
          title: value(form, "title"),
          input: objectInput(form, "input", "输入"),
          expectations: objectInput(form, "expectations", "预期"),
          rubric: objectInput(form, "rubric", "评分规则"),
          tags: value(form, "tags")
            .split(/[,，]/)
            .map((v) => v.trim())
            .filter(Boolean),
          active: form.has("active"),
        };
        if (
          captured &&
          (Object.keys(fields.expectations).length === 0 ||
            !form.has("reviewed"))
        )
          throw new InputProblem("请补齐预期并确认审核。");
        return sample && !captured
          ? updateEvalCase(
              { id: sample.id },
              { ...fields, version: sample.version },
            )
          : createEvalCase({ ...fields, datasetId });
      }}
    >
      <TextField
        label="用例标题"
        required
        name="title"
        maxLength={200}
        defaultValue={sample?.title}
      />
      <TextField
        label="标签"
        name="tags"
        defaultValue={sample?.tags.join(", ")}
        placeholder="多个标签用逗号分隔"
      />
      <JsonField name="input" initial={sample?.input} label="输入" />
      <JsonField
        name="expectations"
        initial={sample?.expectations}
        label="预期"
      />
      <JsonField name="rubric" initial={sample?.rubric} label="评分规则" />
      {captured && (
        <Field orientation="horizontal">
          <Checkbox id="reviewed" required name="reviewed" />
          <FieldLabel htmlFor="reviewed">
            已核对输入和预期，确认不含私人内容
          </FieldLabel>
        </Field>
      )}
      <ActiveSwitch initial={sample?.active ?? true} />
    </SaveForm>
  );
}

export function CaptureForm({
  datasetId,
  done,
}: FormProps & { datasetId: string }) {
  return (
    <SaveForm
      done={done}
      submitLabel="采集脱敏样本"
      save={(form) => {
        const projectId = value(form, "project"),
          runId = value(form, "run");
        if (!isProjectID(projectId) || !isProjectID(runId))
          throw new InputProblem("请填写有效的项目和运行 ID");
        return captureEvalRun({ projectId, runId }, { datasetId });
      }}
    >
      <Typeset variant="muted">
        只采集本人有权读取的失败或取消记录，保留状态与调用计数。样本默认停用，审核后另建用例。
      </Typeset>
      <TextField label="项目 ID" name="project" required autoComplete="off" />
      <TextField label="运行 ID" name="run" required autoComplete="off" />
    </SaveForm>
  );
}
