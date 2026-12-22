"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import {
  deleteEvalCase,
  deleteEvalDataset,
  deleteEvalSuite,
  listEvalCases,
  listEvalDatasets,
  listEvalRuns,
  listEvalSuites,
  listRegisteredGraders,
  runEvalSuite,
} from "@/api/agentGovernance";
import { toast } from "@/components/feedback/notification";
import { AdminHeading } from "@/components/governance/admin-layout";
import {
  type ConfirmAction,
  Confirmation,
} from "@/components/governance/confirmation";
import { Panel } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { readErrorMessage } from "@/lib/read-error";
import { QueryState } from "./common";
import { CaptureForm, CaseForm, DatasetForm } from "./eval-dataset-forms";
import { Results, EvalDetails } from "./eval-results";
import { SuiteForm } from "./eval-suite-form";

type Editor =
  | { kind: "数据集"; dataset?: API.EvalDatasetView }
  | { kind: "用例"; sample?: API.EvalCaseView }
  | { kind: "套件"; suite?: API.EvalSuiteView }
  | { kind: "采集样本" };
const choices = {
  数据集: deleteEvalDataset,
  用例: deleteEvalCase,
  套件: deleteEvalSuite,
};

export function EvalsPanel() {
  const [datasetId, selectDataset] = useState("");
  const [suiteId, selectSuite] = useState("");
  const [runId, setRun] = useState("");
  const [editor, setEditor] = useState<Editor>();
  const [action, confirm] = useState<ConfirmAction | null>(null);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const catalog = useSWR("eval-catalog", async () => {
    const [datasets, graders, suites] = await Promise.all([
      listEvalDatasets(),
      listRegisteredGraders(),
      listEvalSuites(),
    ]);
    return {
      datasets: datasets.items,
      graders: graders.items,
      suites: suites.items,
    };
  });
  const { datasets = [], graders = [], suites = [] } = catalog.data ?? {};
  const dataset = datasets.find((row) => row.id === datasetId) ?? datasets[0];
  const filtered = suites.filter((row) => row.datasetId === dataset?.id);
  const suite = filtered.find((row) => row.id === suiteId) ?? filtered[0];
  const samples = useSWR(dataset ? ["cases", dataset.id] : null, () =>
    listEvalCases({ datasetId: dataset!.id }),
  );
  const runs = useSWR(suite ? ["runs", suite.id] : null, () =>
    listEvalRuns({ suiteId: suite!.id, limit: 100 }),
  );
  async function refresh() {
    await Promise.all([catalog.mutate(), samples.mutate(), runs.mutate()]);
  }
  const done = () => {
    setEditor(undefined);
    void refresh();
  };
  function remove(kind: keyof typeof choices, id: string, title: string) {
    confirm({
      title: "删除" + kind + "？",
      effect: "将删除「" + title + "」。已有引用的记录请改为停用。",
      destructive: true,
      confirmLabel: "删除",
      run: async (_, signal) => {
        const response = await choices[kind]({ id }, { signal });
        if (!response.deleted) toast.warning("未删除，记录已被引用或已移除");
        else toast.success("已删除");
      },
    });
  }
  async function run() {
    if (!suite?.active || !dataset?.active || running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await runEvalSuite(
        { idOrSlug: suite.id },
        { triggerSource: "admin_manual" },
      );
      setRun(result.id);
    } catch (cause) {
      toast.error(readErrorMessage(cause));
    } finally {
      running.current = false;
      setBusy(false);
      void runs.mutate();
    }
  }
  if (catalog.error || !catalog.data)
    return <QueryState error={catalog.error} retry={catalog.mutate} />;
  return (
    <>
      <AdminHeading title="动态 Evals" hideTitle>
        <Button onClick={() => setEditor({ kind: "数据集" })}>
          新建数据集
        </Button>
      </AdminHeading>
      {dataset ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="评测数据集"
              value={dataset.id}
              onChange={(e) => {
                selectDataset(e.target.value);
                selectSuite("");
              }}
            >
              {datasets.map((d) => (
                <NativeSelectOption key={d.id} value={d.id}>
                  {d.name}
                  {d.active ? "" : "（已停用）"}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button
              variant="outline"
              onClick={() => setEditor({ kind: "数据集", dataset })}
            >
              编辑数据集
            </Button>
            <Button
              variant="ghost"
              onClick={() => remove("数据集", dataset.id, dataset.name)}
            >
              删除数据集
            </Button>
          </div>
          <Panel
            title="评测用例"
            actions={
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!dataset.active}
                  onClick={() => setEditor({ kind: "采集样本" })}
                >
                  采集样本
                </Button>
                <Button
                  size="sm"
                  disabled={!dataset.active}
                  onClick={() => setEditor({ kind: "用例" })}
                >
                  新建用例
                </Button>
              </div>
            }
          >
            {samples.error || !samples.data ? (
              <QueryState error={samples.error} retry={samples.mutate} />
            ) : samples.data.items.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>用例</TableHead>
                    <TableHead>版本</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {samples.data.items.map((item) => {
                    const captured = item.sourceType === "captured_from_run";
                    return (
                      <TableRow key={item.id}>
                        <TableCell>{item.title}</TableCell>
                        <TableCell>{item.version}</TableCell>
                        <TableCell>
                          {captured ? "待审核" : item.active ? "启用" : "停用"}
                        </TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setEditor({ kind: "用例", sample: item })
                            }
                          >
                            {captured ? "审核样本" : "编辑用例"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => remove("用例", item.id, item.title)}
                          >
                            删除
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : (
              <p className="text-sm text-muted-foreground">暂无用例</p>
            )}
          </Panel>
          <Panel
            title="评测套件"
            actions={
              <Button
                size="sm"
                disabled={!dataset.active}
                onClick={() => setEditor({ kind: "套件" })}
              >
                新建套件
              </Button>
            }
          >
            {suite ? (
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  aria-label="评测套件"
                  value={suite.id}
                  onChange={(e) => selectSuite(e.target.value)}
                >
                  {filtered.map((item) => (
                    <NativeSelectOption key={item.id} value={item.id}>
                      {item.name}
                      {item.active ? "" : "（已停用）"}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setEditor({ kind: "套件", suite })}
                >
                  编辑套件
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => remove("套件", suite.id, suite.name)}
                >
                  删除套件
                </Button>
                <Button
                  size="sm"
                  className="ml-auto"
                  disabled={
                    busy ||
                    !dataset.active ||
                    !suite.active ||
                    !!samples.error ||
                    !samples.data?.items.some(
                      (c) => c.active && c.sourceType === "manual",
                    )
                  }
                  onClick={() => void run()}
                >
                  {busy ? "评测中…" : "开始评测"}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">暂无套件</p>
            )}
          </Panel>
          {suite &&
            (runs.error || !runs.data ? (
              <QueryState error={runs.error} retry={runs.mutate} />
            ) : (
              <Results runs={runs.data.items} open={setRun} />
            ))}
        </>
      ) : (
        <ContentState title="暂无数据集" />
      )}
      {editor && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(undefined);
          }}
        >
          <DialogContent className="max-h-[85dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editor.kind}</DialogTitle>
              <DialogDescription>
                {editor.kind === "数据集" ? "管理评测数据集" : dataset?.name}
              </DialogDescription>
            </DialogHeader>
            {editor.kind === "数据集" ? (
              <DatasetForm
                dataset={editor.dataset}
                done={done}
                select={selectDataset}
              />
            ) : (
              dataset &&
              (editor.kind === "采集样本" ? (
                <CaptureForm datasetId={dataset.id} done={done} />
              ) : editor.kind === "用例" ? (
                <CaseForm
                  datasetId={dataset.id}
                  sample={editor.sample}
                  done={done}
                />
              ) : (
                <SuiteForm
                  suite={editor.suite}
                  datasetId={dataset.id}
                  graders={graders}
                  runs={runs.data?.items ?? []}
                  done={done}
                />
              ))
            )}
          </DialogContent>
        </Dialog>
      )}
      <Confirmation
        action={action}
        onClose={() => confirm(null)}
        onDone={refresh}
      />
      {runId && <EvalDetails id={runId} close={() => setRun("")} />}
    </>
  );
}
