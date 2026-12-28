import {DomainError} from '@/modules/skill/skill-domains.loader.js';

const inputKinds = {
  destination: '目标画布',
  selection: '画布选区',
  references: '引用的画布节点',
  shot: '所选分镜',
  script: '剧本选段',
  project: '项目原文',
  material: '参考素材或引用消息',
  method: '所选方法的项目资料',
} as const;
export type InputKind = keyof typeof inputKinds;
type Problem =
  'invalid' | 'changed' | 'denied' | 'unavailable' | 'timeout' | 'missing';
const advice: Record<Problem, string> = {
  invalid: '的版本或范围不完整，请重新选择。',
  changed: '已变更，请重新选择当前版本。',
  denied: '当前不可访问，请核对权限。',
  unavailable: '暂时无法核实，请稍后重试。',
  timeout: '读取超时，请稍后重试。',
  missing: '没有匹配结果，请核对来源后重新选择。',
};

// No caller-provided text, error payload or private owner ID in logs and SSE.
export class InputIssue extends DomainError {
  constructor(
    readonly kind: InputKind,
    readonly problem: Problem,
  ) {
    super('domain_dependency_unavailable', inputKinds[kind] + advice[problem]);
  }
}

function problemFor(cause: unknown): Problem {
  if (!cause || typeof cause !== 'object') return 'unavailable';
  const code = 'code' in cause ? cause.code : undefined;
  const status =
    'status' in cause
      ? cause.status
      : 'statusCode' in cause
        ? cause.statusCode
        : undefined;
  if (
    (cause instanceof Error && cause.name === 'TimeoutError') ||
    code === 'ETIMEDOUT' ||
    code === 'deadline_exceeded' ||
    status === 408 ||
    status === 504
  )
    return 'timeout';
  if (
    status === 403 ||
    status === 401 ||
    code === 'unauthorized' ||
    code === 'forbidden'
  )
    return 'denied';
  if (status === 409 || code === 'revision_conflict') return 'changed';
  if (status === 422 || code === 'invalid_request') return 'invalid';
  return 'unavailable';
}

// A failed required read must not become an empty observation. Optional
// discoveries use the tool registry's existing partial-delivery contract.
export async function observeInput<T>(
  kind: InputKind,
  signal: AbortSignal,
  read: () => Promise<T> | T,
): Promise<T> {
  signal.throwIfAborted();
  try {
    const resolved = await read();
    signal.throwIfAborted();
    return resolved;
  } catch (cause) {
    signal.throwIfAborted();
    if (cause instanceof InputIssue)
      throw cause.kind === kind ? cause : new InputIssue(kind, cause.problem);
    if (
      cause instanceof DomainError &&
      cause.code === 'domain_contract_mismatch'
    )
      throw new InputIssue(kind, 'invalid');
    throw new InputIssue(kind, problemFor(cause));
  }
}

// Keep the admitted source pins on the original input. The public projection
// records categories and counts only, never the documents, labels or URLs.
export interface TurnInputs {
  selection: number;
  references: number;
  shots: number;
  subjects: number;
  excerpt: boolean;
  project: boolean;
  method: boolean;
  quote: boolean;
  media: number;
}
export function inputContext(observed: TurnInputs) {
  return {
    hasSelection: !!(
      observed.selection ||
      observed.references ||
      observed.shots ||
      observed.subjects ||
      observed.excerpt
    ),
    hasMediaPins: observed.media > 0,
  };
}

export function referenceData(value: unknown) {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e');
}
