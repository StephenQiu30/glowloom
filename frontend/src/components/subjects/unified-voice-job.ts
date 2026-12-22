"use client";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  createSubjectVoiceJob,
  getSubjectVoiceCommand,
  getSubjectVoiceJob,
  listSubjectVoiceOptions,
} from "@/api/subjects";
import {
  captureRequestContext,
  RequestError,
  subscribeContextChange,
} from "@/lib/request";
import type { SelectedSubjectMedia } from "./unified-contracts";
import {
  requireSubjectVoiceJob,
  requireSubjectVoiceOptions,
  subjectVoiceError,
  type SubjectVoiceInput,
  type SubjectVoiceJob,
  type SubjectVoiceOptions,
} from "./unified-voice-contracts";

type Phase =
  | "idle"
  | "options"
  | "submitting"
  | "waiting"
  | "ready"
  | "failed"
  | "unavailable"
  | "unknown"
  | "read_error"
  | "unrecorded"
  | "import_pending";
type Operation = {
  key: string;
  context: AbortSignal;
  input: SubjectVoiceInput;
  modelVersion: string;
  job: SubjectVoiceJob | null;
  submission?: { state: "unrecorded" } | { state: "rejected"; code: string };
};
type SubjectVoiceRecovery = { operation: Operation | null };
export function createSubjectVoiceRecovery(): SubjectVoiceRecovery {
  return { operation: null };
}
const unknownSubmission = "音色任务提交结果尚未确认，请恢复读取。";
const importPending = "音频已生成，保存尚未完成。重试保存音频不会重新合成。";
const unrecorded = "暂未查到任务记录。可重试原请求，原意图和请求标识保持不变。";
type Feedback = { phase: Phase; error: string };
function jobFeedback(job: SubjectVoiceJob): Feedback | undefined {
  if (job.status === "succeeded") return { phase: "ready", error: "" };
  if (job.status === "failed")
    return { phase: "failed", error: subjectVoiceError(job.error_code) };
  if (job.status === "unknown")
    return {
      phase: "unknown",
      error: "音色生成结果尚未确认，请恢复读取；不会自动重新生成。",
    };
  if (job.status === "ingesting" && job.error_code === "media_import_pending")
    return { phase: "import_pending", error: importPending };
}
function resumeFeedback(op: Operation | null): Feedback {
  if (!op || op.context.aborted) return { phase: "idle", error: "" };
  if (op.submission?.state === "unrecorded")
    return { phase: "unrecorded", error: unrecorded };
  if (op.submission?.state === "rejected")
    return { phase: "failed", error: subjectVoiceError(op.submission.code) };
  if (!op.job) return { phase: "unknown", error: unknownSubmission };
  return (
    jobFeedback(op.job) ?? {
      phase: "read_error",
      error: "配音任务已有记录，请恢复读取。",
    }
  );
}
const isActive = (phase: Phase) =>
  [
    "options",
    "submitting",
    "waiting",
    "unknown",
    "read_error",
    "unrecorded",
    "import_pending",
  ].includes(phase);
const sample = "你好，很高兴与你一起创作。";
export function useSubjectVoiceJob({
  actorID,
  scopeID,
  onReady,
  recovery,
}: {
  actorID: string;
  scopeID: string;
  onReady?: (name: string, media: SelectedSubjectMedia) => void;
  recovery?: SubjectVoiceRecovery;
}) {
  const [record] = useState(() => recovery ?? createSubjectVoiceRecovery());
  const [initial] = useState(() => resumeFeedback(record.operation));
  const [phase, setPhase] = useState<Phase>(initial.phase);
  const [options, setOptions] = useState<SubjectVoiceOptions | null>(null);
  const [job, setJob] = useState(() =>
    initial.phase === "idle" ? null : (record.operation?.job ?? null),
  );
  const [error, setError] = useState(initial.error);
  const phaseRef = useRef<Phase>(initial.phase);
  const optionRef = useRef<SubjectVoiceOptions | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const attempt = useRef(0);
  const accepted = useRef("");
  const callback = useRef(onReady);
  const clearRetiredContext = useEffectEvent(() => reset());
  useEffect(() => subscribeContextChange(() => clearRetiredContext()), []);
  useEffect(() => {
    callback.current = onReady;
  }, [onReady]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [actorID, scopeID]);
  function change(value: Phase) {
    phaseRef.current = value;
    setPhase(value);
  }
  function stop() {
    request.current?.abort();
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }
  function flight() {
    stop();
    const controller = new AbortController();
    request.current = controller;
    const { signal, isCurrent } = captureRequestContext(controller.signal);
    return {
      signal,
      current: () => mounted.current && isCurrent(),
    };
  }
  function accept(value: unknown, op: Operation, signal: AbortSignal) {
    const next = requireSubjectVoiceJob(
      value,
      actorID,
      scopeID,
      op.input,
      op.modelVersion,
      op.job ?? undefined,
    );
    op.submission = undefined;
    op.job = next;
    setJob(next);
    const feedback = jobFeedback(next) ?? { phase: "waiting", error: "" };
    change(feedback.phase);
    setError(feedback.error);
    if (next.status === "succeeded") {
      if (accepted.current !== next.id) {
        accepted.current = next.id;
        callback.current?.(next.name, next.result!);
      }
    } else if (feedback.phase === "waiting") {
      timer.current = setTimeout(() => {
        if (!signal.aborted) void read(op);
      }, 1500);
    }
  }
  async function read(op: Operation) {
    if (!op.job || op.context.aborted) return;
    const task = flight();
    change("waiting");
    setError("");
    try {
      const value = await getSubjectVoiceJob(
        { job_id: op.job.id },
        { signal: task.signal },
      );
      if (task.current()) accept(value, op, task.signal);
    } catch (reason) {
      if (task.current()) {
        change("read_error");
        setError(
          reason instanceof RequestError
            ? subjectVoiceError(reason.code)
            : "暂时无法读取音色任务，请恢复读取。",
        );
      }
    }
  }
  async function submit(op: Operation) {
    if (op.context.aborted) return;
    const task = flight();
    op.submission = undefined;
    change("submitting");
    setError("");
    try {
      const value = await createSubjectVoiceJob(op.input, {
        headers: { "Idempotency-Key": op.key },
        signal: task.signal,
      });
      if (task.current()) accept(value, op, task.signal);
    } catch (reason) {
      if (task.current()) {
        const rejected =
          reason instanceof RequestError &&
          reason.status >= 400 &&
          reason.status < 500;
        if (rejected && !op.job)
          op.submission = { state: "rejected", code: reason.code };
        change(rejected ? "failed" : "unknown");
        setError(rejected ? subjectVoiceError(reason.code) : unknownSubmission);
      }
    }
  }
  async function generate(
    releaseID: string,
    voiceKey: string,
    name: string,
    text: string,
  ) {
    if (phaseRef.current !== "options") return;
    const model = optionRef.current?.models.find(
      (model) => model.release_id === releaseID,
    );
    if (
      !model ||
      !model.voices.some((voice) => voice.key === voiceKey) ||
      !name.trim() ||
      name.trim().length > 20 ||
      !text.trim() ||
      Array.from(text.trim()).length > 500
    ) {
      setError("请选择模型与音色，名称最多20字，试听文本最多500字。");
      return;
    }
    const op: Operation = {
      key: crypto.randomUUID(),
      context: captureRequestContext().signal,
      modelVersion: model.model_version_id,
      job: null,
      input: {
        draft_intent_id: crypto.randomUUID(),
        release_id: releaseID,
        voice_key: voiceKey,
        name: name.trim(),
        text: text.trim(),
      },
    };
    record.operation = op;
    setJob(null);
    await submit(op);
  }
  async function begin(browseOnly = false) {
    if (isActive(phaseRef.current)) return;
    const task = flight();
    change("options");
    setError("");
    try {
      const result = requireSubjectVoiceOptions(
        await listSubjectVoiceOptions({ signal: task.signal }),
        actorID,
        scopeID,
      );
      if (!task.current()) return;
      optionRef.current = result;
      setOptions(result);
      if (!result.available) {
        change("unavailable");
        setError(
          browseOnly
            ? "音色库暂不可用，请稍后重试。"
            : subjectVoiceError(result.reason),
        );
        return;
      }
      // Browsing the voice catalogue is read-only, even for single-model spaces.
      if (browseOnly) return;
      const model = result.models.length === 1 ? result.models[0] : null;
      if (model?.default_voice_key) {
        ++attempt.current;
        await generate(
          model.release_id,
          model.default_voice_key,
          `智能配音${attempt.current}`,
          sample,
        );
      } else {
        change("unavailable");
        setError("智能配音暂不可用，请稍后重试。");
      }
    } catch (reason) {
      if (task.current()) {
        change("unavailable");
        setError(
          browseOnly
            ? "音色库读取失败，请重试。"
            : reason instanceof RequestError
              ? subjectVoiceError(reason.code)
              : "暂时无法读取语音配置，请重试。",
        );
      }
    }
  }
  async function recover() {
    const op = record.operation;
    if (!op || op.context.aborted || !isActive(phaseRef.current)) return;
    if (op.job) {
      await read(op);
      return;
    }
    const task = flight();
    change("submitting");
    setError("");
    try {
      const receipt = await getSubjectVoiceCommand(
        { key: op.key },
        { signal: task.signal },
      );
      if (!task.current()) return;
      if (receipt.state === "recorded" && receipt.job)
        accept(receipt.job, op, task.signal);
      else if (receipt.state === "unrecorded" && !receipt.job) {
        op.submission = { state: "unrecorded" };
        change("unrecorded");
        setError(unrecorded);
      } else throw new RequestError("invalid_receipt");
    } catch (reason) {
      if (task.current()) {
        change("unknown");
        setError(
          reason instanceof RequestError
            ? subjectVoiceError(reason.code)
            : "暂时无法查证音色任务，请恢复读取。",
        );
      }
    }
  }
  async function retryOriginal() {
    const op = record.operation;
    if (
      op &&
      (phaseRef.current === "unrecorded" ||
        (phaseRef.current === "import_pending" &&
          op.job?.status === "ingesting" &&
          op.job.error_code === "media_import_pending"))
    )
      await submit(op);
  }
  function pause() {
    if (!["options", "submitting", "waiting"].includes(phaseRef.current))
      return;
    stop();
    const next = resumeFeedback(record.operation);
    change(next.phase);
    setError(next.error);
  }
  function reset() {
    stop();
    record.operation = null;
    optionRef.current = null;
    setJob(null);
    setOptions(null);
    setError("");
    change("idle");
  }
  return {
    phase,
    options,
    job,
    error,
    active: isActive(phase),
    begin: () => begin(),
    browse: () => begin(true),
    generate,
    recover,
    retryOriginal,
    pause,
    reset,
  };
}
