import {
  adoptAgentAssetDraft,
  createAgentRun,
  createAgentSession,
  getAgentEpisodeProduction,
  getAgentRun,
  getAgentSubmission,
  previewAgentAssetDraft,
  setAgentEpisodeProduction,
} from "@/api/agent";
import { listScriptSources } from "@/api/script";
import { queryScriptOccurrences } from "@/api/scriptOccurrence";
import { isProjectID } from "@/components/projects/project";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import type { ScriptExcerpt } from "@/components/conversations/use-conversation";
import {
  isApprovalOutcomeUnknown,
  terminalStatuses,
} from "@/components/conversations/conversation-state";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import { readBook } from "./script-analysis";
import {
  assetNameKey,
  matchingDefinitions,
  projectDefinitions,
  scriptAssets,
  type AssetKind,
} from "./script-assets";

export const groupSize = 10;
export const batchWidth = 3;
export const assetSkill = "drama-scene-assets";
export type BookInput = {
  owner: string;
  pid: string;
  canvas: string;
  version: string;
  episodes: API.Episode[];
  model: string;
  digest: string;
  signal: AbortSignal;
};
export type EpisodeResult = {
  no: number;
  sid?: string;
  canvas?: string;
  rid?: string;
  cards: number;
  created: number;
  linked: number;
  supplemental?: number;
  review: string[];
  error?: string;
};
function check(valid: unknown): asserts valid {
  if (!valid) throw new RequestError("invalid_receipt");
}

export function bookPlan(
  pid: string,
  version: string,
  episodes: API.Episode[],
  source: API.SourceSummary,
) {
  const { id: source_id, source_lineage_id: lineage_id } = source;
  const split = episodes[0]?.split_set_id;
  check(
    isProjectID(source_id) &&
      isProjectID(lineage_id) &&
      isProjectID(split) &&
      source.char_count === episodes.at(-1)?.span_end,
  );
  const seen = new Set<string>();
  return episodes.map((e, i) => {
    const start = e.span_start!,
      end = e.span_end!;
    check(
      isProjectID(e.id) &&
        !seen.has(e.id) &&
        !e.is_delete &&
        e.project_id === pid &&
        e.script_version_id === version &&
        e.split_set_id === split &&
        Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) &&
        start >= 0 &&
        end > start &&
        (!i || start === episodes[i - 1]?.span_end),
    );
    if (end - start > 8000)
      throw new Error("第" + (i + 1) + "集超过 8,000 字，请先分场选择原文。");
    seen.add(e.id);
    return {
      eid: e.id,
      no: e.seq_no ?? i + 1,
      pin: { version_id: version, source_id, lineage_id, start, end },
    };
  });
}
type Part = ReturnType<typeof bookPlan>[number];
type Node = { kind: AssetKind; title: string; node: string };
export function checkedNodes(
  draft: Record<string, unknown> | undefined,
  canvas: string,
  pin: ScriptExcerpt,
): Node[] {
  const src = draft?.source as ScriptExcerpt | undefined;
  check(
    draft &&
      src &&
      Object.entries(pin).every(
        ([k, v]) => src[k as keyof ScriptExcerpt] === v,
      ) &&
      draft.canvas_id === canvas &&
      (draft.status === "written" || draft.status === "reused") &&
      Array.isArray(draft.nodes) &&
      draft.nodes.length > 0,
  );
  const seen = new Set<string>();
  return draft.nodes.map((item) => {
    const { node_id: node, title, kind } = item;
    check(
      isProjectID(node) &&
        !seen.has(node) &&
        typeof title === "string" &&
        title.trim() &&
        (kind === "character" || kind === "scene" || kind === "prop"),
    );
    seen.add(node);
    return { kind: kind === "scene" ? "location" : kind, title, node };
  });
}

export function mergeReferences(
  current: API.EpisodeDefinition[],
  incoming: API.EpisodeReference[],
) {
  const map = new Map<string, API.EpisodeReference>();
  for (const { kind, entry_id, version_id, image_id, image_revision } of [
    ...current,
    ...incoming,
  ]) {
    check(kind && isProjectID(entry_id) && isProjectID(version_id));
    const previous = map.get(entry_id);
    if (previous) {
      if (previous.version_id !== version_id || previous.kind !== kind)
        throw new Error("本集已有其他设定版本，请先核对。");
    } else
      map.set(entry_id, {
        kind,
        entry_id,
        version_id,
        ...(image_id ? { image_id, image_revision } : {}),
      });
  }
  return [...map.values()];
}

async function linkEpisode(
  input: BookInput,
  part: Part,
  refs: API.EpisodeReference[],
) {
  const { pid, signal, canvas } = input;
  const params = { pid, eid: part.eid };
  const before = await getAgentEpisodeProduction(params, { signal });
  check(
    before.episode_id === part.eid &&
      before.canvas_id === canvas &&
      before.scenes?.length,
  );
  if (before.needs_review) throw new Error("分集已变化，请先复核原有引用。");
  const references = mergeReferences(before.definitions ?? [], refs);
  if (before.continuity && references.length === before.definitions?.length)
    return;
  if (before.scenes.some((s) => s.deliveries?.length))
    throw new Error("本集已有分镜，请手动核对引用。");
  const result = await setAgentEpisodeProduction(
    params,
    { expected_revision: before.revision ?? 0, references },
    { signal },
  );
  check(
    result.episode_id === part.eid &&
      result.canvas_id === canvas &&
      result.continuity &&
      !result.needs_review &&
      references.every((ref) =>
        result.definitions?.some(
          (d) =>
            d.entry_id === ref.entry_id &&
            d.kind === ref.kind &&
            d.version_id === ref.version_id &&
            (!ref.image_id ||
              (ref.image_id === d.image_id &&
                ref.image_revision === d.image_revision)),
        ),
      ),
  );
}

// A tab reload resumes the same accepted submission. A new paid request is
// possible only after a known failure and another explicit user decision.
async function requestKey(key: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
  );
  bytes[6] = (bytes[6]! & 15) | 128;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes.slice(0, 16), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

// Only use unambiguous screenplay introductions for short-name matching.
// Narrative mentions alone are not a sufficient basis for an alias.
export function scriptCast(text: string) {
  const names = new Set<string>();
  for (const m of text.matchAll(
    /\b([A-Z][A-Z'-]+ [A-Z][A-Z'-]+)\s*\(\d{1,2}s?\b/g,
  ))
    names.add(m[1]!);
  for (const m of text.matchAll(
    /\b\d{1,2}[- ]year[- ]old(?: [a-z]+,?)? ([A-Z][A-Z'-]+ [A-Z][A-Z'-]+)\b/g,
  ))
    names.add(m[1]!);
  return [...names];
}

export function sameRoleNames(name: string, cast: string[]) {
  const key = assetNameKey(name);
  const first = key.split(" ")[0]!;
  const names = cast.filter(
    (full) => assetNameKey(full).split(" ")[0] === first,
  );
  if (names.length !== 1 || !(first === key || assetNameKey(names[0]!) === key))
    return [name];
  return [first, names[0]!];
}

function sourceWords(value: string) {
  return assetNameKey(value)
    .replace(/[’‘]/gu, "'")
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim();
}

function referenceKeys(kind: AssetKind, name: string, cast: string[]) {
  if (kind === "character") return sameRoleNames(name, cast).map(assetNameKey);
  const title = sourceWords(name);
  const owned = kind === "prop" && /^(.+?)'s (.+)$/u.exec(title);
  if (!owned) return [title];
  return sameRoleNames(owned[1]!, cast).map(
    (owner) => sourceWords(owner) + "'s " + owned[2]!,
  );
}

function matchingAssets(
  kind: AssetKind,
  name: string,
  cast: string[],
  list: API.Summary[],
  subjects: API.SceneSubject[] = [],
) {
  const keys = referenceKeys(kind, name, cast);
  const matches = new Set(
    [name, ...keys].flatMap((key) => matchingDefinitions(list, key, subjects)),
  );
  for (const entry of list) {
    if (
      entry.name &&
      referenceKeys(kind, entry.name, cast).some((k) => k && keys.includes(k))
    )
      matches.add(entry);
  }
  return [...matches];
}

// Only restore an unambiguous confirmed reference. Script clues never create a
// new definition, select a draft revision or turn a narrative mention into a role.
export function reuseFromScript(
  pid: string,
  body: string,
  cast: string[],
  entries: Map<AssetKind, API.Summary[]>,
  subjects: API.SceneSubject[] = [],
) {
  const refs: API.EpisodeReference[] = [];
  function append(kind: AssetKind, name: string) {
    const matches = matchingAssets(
      kind,
      name,
      cast,
      entries.get(kind) ?? [],
      subjects,
    );
    const head = matches[0]?.head;
    if (
      matches.length !== 1 ||
      head?.project_id !== pid ||
      head.kind !== kind ||
      head.deleted ||
      head.redirect_id ||
      !isProjectID(head.id) ||
      !isProjectID(head.confirmed_version_id) ||
      head.confirmed_version_id !== head.current_version_id
    )
      return;
    refs.push({
      kind,
      entry_id: head.id,
      version_id: head.confirmed_version_id,
    });
  }
  const lines = body.split("\n");
  for (const clue of scriptAssets(body)) {
    if (
      /^\s*[*_#]*(?:人物|角色|场景|道具)\s*[：:]/u.test(
        lines[clue.sourceLine] ?? "",
      )
    )
      continue;
    if (clue.kind === "character" || clue.kind === "location")
      append(clue.kind, clue.name);
  }
  const literal = " " + sourceWords(body) + " ";
  for (const entry of entries.get("prop") ?? []) {
    if (
      entry.name &&
      referenceKeys("prop", entry.name, cast).some(
        (k) => k.includes("'s ") && literal.includes(" " + k + " "),
      )
    )
      append("prop", entry.name);
  }
  return refs;
}

function supportedTitle(
  kind: AssetKind,
  title: string,
  body: string,
  cast: string[],
) {
  const name = sourceWords(title);
  const source = sourceWords(body);
  if (!name) return false;
  const contains = (term: string) =>
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(term)
      ? source.includes(term)
      : (" " + source + " ")
          .replaceAll("'s ", " ")
          .includes(" " + term.replace(/'s$/u, "") + " ");
  if ((" " + source + " ").includes(" " + name + " ")) return true;
  if (kind === "character")
    return sameRoleNames(title, cast).some((n) => contains(sourceWords(n)));
  if (contains(name)) return true;
  if (kind === "location") return false;
  // A short personal title can be inferred from the excerpt. An explicit
  // conflicting possessive, or an owner with no matching object, cannot.
  const owned = /^(.+?)'s (.+)$/u.exec(name);
  const reversed = /^(.+?) of (.+)$/u.exec(name);
  const owner = owned?.[1] ?? reversed?.[2];
  const object = owned?.[2] ?? reversed?.[1] ?? name;
  if (owner) {
    const [first] = owner.split(" ");
    if (!contains(owner) && !contains(first!)) return false;
    for (const m of source.matchAll(/(\p{L}+)'s /gu)) {
      if (
        (source + " ").startsWith(object + " ", m.index + m[0].length) &&
        !owner.split(" ").includes(m[1]!)
      )
        return false;
    }
  }
  if (contains(object)) return true;
  const words = object
    .split(" ")
    .filter(
      (word) =>
        word.length >= 3 && !/^(the|and|her|his|for|from|with)$/u.test(word),
    );
  return words.length >= 2 && words.every(contains);
}

export function requiresReview(
  kind: AssetKind,
  title: string,
  description: string,
  body: string,
  cast: string[] = [],
) {
  if (!supportedTitle(kind, title, body, cast)) return true;
  // Keep the original candidate visible on the canvas. A model disclaimer
  // is not permission to silently turn a mention into a confirmed asset.
  if (
    /^(?:【|\[)?(?:仅(?:被)?提及|只是提及|未出场且未发声|mention(?:ed)? only)|不(?:应|予|需|用)?建卡|不(?:出镜|出场)[，、\s]*不发声/iu.test(
      description.trim(),
    )
  )
    return true;
  // A translated name cannot be identified as a unique original-language
  // prop by comparing names alone. Preserve it for manual reconciliation.
  return (
    kind === "prop" &&
    /\p{Script=Han}/u.test(title) &&
    !/\p{Script=Han}/u.test(body)
  );
}

export function assetFailure(code: unknown) {
  switch (code) {
    case "domain_contract_mismatch":
      return "卡片格式或内容未通过校验，未入库。";
    case "domain_dependency_unavailable":
      return "未收到画布写入回执，请先核对会话。";
    case "lease_expired_recovered":
      return "任务中断，原请求的费用可能仍在对账。重试将发起新请求。";
    case "agent_budget_exceeded":
      return "本次任务达到用量上限。";
    case "execution_outcome_unknown":
      return "任务结果尚未核实，请在会话中确认。";
    case "agent_access_denied":
      return "当前账号无权使用这份原稿。";
    default:
      return "任务未完成，请先查看会话。";
  }
}
function issue(cause: unknown) {
  if (cause instanceof RequestError)
    return cause.code === "invalid_receipt"
      ? "回执与原稿或目标资产不一致，已暂停本集入库。"
      : readErrorMessage(cause);
  return cause instanceof Error ? cause.message : "暂时无法解析，请稍后重试。";
}
function episodeInput(
  part: Part,
  body: string,
  names: string[],
  repair: boolean,
) {
  const draft = emptyPromptDraft();
  const hints = scriptAssets(body)
    .map((x) => x.name)
    .slice(0, 30);
  const normalized = assetNameKey(body);
  const cast = names.filter((name) =>
    normalized.includes(assetNameKey(name.split(" ")[0]!)),
  );
  const text = [
    "提取本场制作资产。只依据第" +
      part.no +
      "集选文。按出镜、声音、仅提及区分，简述人物关系与变化。只为出场或发声角色、实际场景、关键可见道具各建一张对应类型卡。勿把转场、字幕、公司名、无名旁白或终端播报当人物。",
    "标题必须用剧本原语言，不翻译。角色优先全名，不加括号或造型。场景保留完整地点，去内外景和时间。道具使用原文名词，私人物品明确所有者时用原文所有格，不确定时不要猜测。仅被提及的对象放在回复，不放入卡片。严格保留剧本语言的名称，每卡均含一小段逐字原文，用中文引号包围。每卡80字内，写明稳定的外观特征、集号和当前状态。不虚构外貌，不生成媒体。",
    repair
      ? "上一次交付未通过校验。重新依据选文输出一个紧凑 JSON 对象，只含 reply 和非空 cards，卡片只含 kind、title、text 三个字符串。原句用中文引号，字段内不用换行。"
      : "",
    cast.length ? "全剧姓名拼写参考（以本集为准）" + cast.join("、") : "",
    hints.length ? "本集场头与台词标签供核对 " + hints.join("、") : "",
  ]
    .filter(Boolean)
    .join("\n");
  draft.document.content = [
    { type: "paragraph", content: [{ type: "text", text }] },
  ];
  return draft;
}
async function runEpisode(
  input: BookInput,
  part: Part,
  canvas: string | undefined,
  body: string,
  names: string[],
  out: EpisodeResult,
  retry: boolean,
) {
  const { owner, pid, version, signal, model, digest } = input;
  const scope = ["book-assets", owner, pid, version, part.eid].join("/");
  const session = await createAgentSession(
    { pid },
    {
      request_id: await requestKey(scope),
      title: "全剧资产 · 第" + part.no + "集",
      ...(canvas ? { canvas_id: canvas } : { create_private_canvas: true }),
    },
    { signal },
  );
  const sid = session.id;
  check(
    isProjectID(sid) &&
      session.project_id === pid &&
      isProjectID(session.canvas_id) &&
      (!canvas || session.canvas_id === canvas),
  );
  out.sid = sid;
  out.canvas = session.canvas_id;
  let previous = "",
    revision = session.execution_revision;
  for (;;) {
    const request_id = await requestKey(scope + "/run/" + previous);
    let accepted: API.AcceptedRun;
    let existing = true;
    try {
      accepted = await getAgentSubmission(
        { pid, sid, requestId: request_id },
        { signal },
      );
    } catch (cause) {
      if (!(cause instanceof RequestError && cause.status === 404)) throw cause;
      existing = false;
      accepted = await createAgentRun(
        { pid, sid },
        {
          request_id,
          canvas_id: session.canvas_id,
          expected_execution_revision: revision,
          input: episodeInput(part, body, names, !!previous),
          manifest: {
            model_key: model,
            params: {},
            media_preferences: {},
            skills: [],
            builtin_skills: [{ name: assetSkill, digest }],
            studio_context: { episode_id: part.eid },
            script_excerpt: part.pin,
          },
        },
        { signal },
      );
    }
    const rid = accepted.root_run_id;
    check(accepted.session_id === sid && isProjectID(rid) && rid !== previous);
    out.rid = rid;
    for (let i = 0; ; i++) {
      signal.throwIfAborted();
      const snap = await getAgentRun({ pid, sid, rid }, { signal });
      check(snap.session_id === sid && snap.root_run_id === rid);
      const state = snap.state;
      if (state.status === "completed") {
        const event = snap.events.findLast(
          (e) => e.event_type === "run.completed",
        );
        return checkedNodes(
          event?.payload.canvas_draft,
          session.canvas_id,
          part.pin,
        );
      }
      if (terminalStatuses.has(state.status)) {
        if (
          existing &&
          retry &&
          state.status === "failed" &&
          !isApprovalOutcomeUnknown(state)
        ) {
          previous = rid;
          revision = state.execution_revision;
          break;
        }
        throw new Error(assetFailure(state.failure?.code));
      }
      if (
        i >= 300 ||
        state.pending_proposal ||
        state.status.startsWith("waiting")
      )
        throw new Error("请在对应会话核对运行状态后继续。");
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

async function archive(
  input: BookInput,
  part: Part,
  nodes: Node[],
  out: EpisodeResult,
  names: string[],
  body: string,
) {
  const { signal, pid } = input;
  const entries = new Map<AssetKind, API.Summary[]>();
  signal.throwIfAborted();
  const [index] = await Promise.all([
    queryScriptOccurrences({ pid }, { limit: 8, queue: true }, { signal }),
    ...(["character", "location", "prop"] as const).map(async (kind) => {
      entries.set(kind, await projectDefinitions(pid, kind));
    }),
  ]);
  check(!index.script_version_id || index.script_version_id === input.version);
  const refs: API.EpisodeReference[] = [];
  // Previews are read-only. Serialize the writes below against each digest.
  const previews = [];
  for (let i = 0; i < nodes.length; i += batchWidth) {
    signal.throwIfAborted();
    previews.push(
      ...(await Promise.all(
        nodes.slice(i, i + batchWidth).map(async ({ kind, title, node }) => {
          const params = { pid, sid: out.sid!, rid: out.rid!, node };
          const p = await previewAgentAssetDraft(params, { signal });
          return { kind, title, node, params, p };
        }),
      )),
    );
  }
  for (const { kind, title, node, params, p } of previews) {
    signal.throwIfAborted();
    check(
      p.canvas_id === out.canvas &&
        p.node_id === node &&
        p.kind === kind &&
        p.name &&
        assetNameKey(p.name) === assetNameKey(title) &&
        p.description?.trim() &&
        p.digest &&
        /^[0-9a-f]{64}$/.test(p.digest),
    );
    if (
      !p.entry_id &&
      requiresReview(kind, title, p.description!, body, names)
    ) {
      out.review.push(title);
      continue;
    }
    const list = entries.get(kind)!;
    const matches = matchingAssets(kind, p.name, names, list, index.subjects);
    const head = matches[0]?.head;
    if (matches.length || p.entry_id) {
      if (
        matches.length !== 1 ||
        head?.deleted ||
        head?.redirect_id ||
        head?.kind !== kind ||
        !isProjectID(head.id) ||
        !isProjectID(head.confirmed_version_id) ||
        head.confirmed_version_id !== head.current_version_id ||
        (p.entry_id &&
          (p.adopted_digest !== p.digest ||
            p.entry_id !== head.id ||
            p.version_id !== head.confirmed_version_id))
      ) {
        out.review.push(title);
        continue;
      }
      refs.push({
        kind,
        entry_id: head.id,
        version_id: head.confirmed_version_id,
      });
      continue;
    }
    check(!p.adopted_digest && !p.version_id);
    const saved = await adoptAgentAssetDraft(
      params,
      { digest: p.digest, expected_revision: 0 },
      { signal },
    );
    const { entry_id, version_id } = saved;
    check(
      saved.node_id === node &&
        saved.canvas_id === out.canvas &&
        saved.kind === kind &&
        saved.digest === p.digest &&
        saved.adopted_digest === p.digest &&
        isProjectID(entry_id) &&
        isProjectID(version_id),
    );
    list.push({
      name: p.name,
      head: {
        id: entry_id,
        project_id: pid,
        kind,
        confirmed_version_id: version_id,
        current_version_id: version_id,
      },
    });
    refs.push({ kind, entry_id, version_id });
    out.created++;
  }
  if (!refs.length) throw new Error("没有可自动关联的设定。");
  const extracted = new Set(refs.map((r) => r.entry_id));
  const linked = mergeReferences(
    refs,
    reuseFromScript(pid, body, names, entries, index.subjects),
  );
  await linkEpisode(input, part, linked);
  out.linked = linked.length;
  out.supplemental = linked.length - extracted.size;
}

export async function analyzeBook(
  input: BookInput,
  completed: EpisodeResult[],
  report: (results: EpisodeResult[]) => void,
  retry: boolean,
) {
  const { pid, version, episodes, signal } = input;
  const page = await listScriptSources(
    { pid, version_id: version, limit: 2 },
    { signal },
  );
  if (
    page.version_id !== version ||
    page.items?.length !== 1 ||
    page.next_position
  )
    throw new Error("请在单一原稿上使用全剧拆解，多份原稿可逐场选择。");
  const plan = bookPlan(pid, version, episodes, page.items[0]!);
  const text = await readBook(
    pid,
    version,
    plan.at(-1)!.pin.end,
    signal,
    () => {},
  );
  const names = scriptCast(text.join(""));
  const results = new Map(completed.map((r) => [r.no, r]));
  const canvases = new Map<number, string>([[0, input.canvas]]);
  const publish = () =>
    report([...results.values()].sort((a, b) => a.no - b.no));
  for (let first = 0; first < plan.length; first += groupSize * batchWidth) {
    for (let offset = 0; offset < groupSize; offset++) {
      signal.throwIfAborted();
      const pending = Array.from(
        { length: batchWidth },
        (_, n) => first + n * groupSize,
      ).filter((group) => plan[group + offset]);
      const batch = await Promise.all(
        pending.map(async (group) => {
          const part = plan[group + offset]!;
          const last = results.get(part.no);
          if (last?.canvas) canvases.set(group, last.canvas);
          if (last?.linked) return;
          const out: EpisodeResult = {
            no: part.no,
            created: last?.created ?? 0,
            cards: 0,
            linked: 0,
            review: [],
          };
          try {
            if (offset && !canvases.has(group))
              throw new Error("待本组画布创建后继续。");
            const nodes = await runEpisode(
              input,
              part,
              canvases.get(group),
              text.slice(part.pin.start, part.pin.end).join(""),
              names,
              out,
              retry,
            );
            out.cards = nodes.length;
            return { part, nodes, out };
          } catch (cause) {
            signal.throwIfAborted();
            out.error = issue(cause);
            results.set(part.no, out);
          } finally {
            if (out.canvas) canvases.set(group, out.canvas);
          }
        }),
      );
      // Only model inference overlaps. Serialize adoption to resolve cross-episode
      // duplicates against the latest confirmed project versions.
      for (const task of batch) {
        if (!task) continue;
        const { part, nodes, out } = task;
        try {
          await archive(
            input,
            part,
            nodes,
            out,
            names,
            text.slice(part.pin.start, part.pin.end).join(""),
          );
        } catch (cause) {
          signal.throwIfAborted();
          out.error = issue(cause);
        }
        results.set(part.no, out);
        publish();
      }
      publish();
      if (
        pending.length &&
        pending.every((group) => results.get(plan[group + offset]!.no)?.error)
      )
        return;
    }
  }
}
