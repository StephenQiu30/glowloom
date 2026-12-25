import {z} from 'zod';
import type {DomainExpert} from '../skill/skill-domains.loader.js';

export const studioExperts: readonly DomainExpert[] = [
  {
    id: 'studio-script',
    role: 'scriptwriter',
    instructions:
      '按集、场与原句梳理人物和事件，区分在场、声音、提及与未核对内容。',
  },
  {
    id: 'studio-art',
    role: 'asset_director',
    instructions: '检查已采用的造型、场景和道具版本，列出缺图与冲突。',
  },
  {
    id: 'studio-board',
    role: 'production',
    instructions:
      '给出分镜草案，逐镜说明景别、动作和衔接。不得提交或修改项目。',
  },
  {
    id: 'studio-continuity',
    role: 'continuity_reviewer',
    instructions: '独立检查跨集连戏，列明依据、冲突与待核范围。',
  },
];
const count = z.number().int().nonnegative();
const snapshot = z.object({
  canvas_id: z.uuid().nullable(),
  has_more: z.boolean(),
  script_available: z.boolean(),
  operations: z
    .array(
      z.object({
        operation_id: z.uuid(),
        status: z.string().regex(/^[a-z_]+$/i),
        capability: z.string().regex(/^[a-z0-9_.-]+$/i),
        cancel_requested: z.boolean(),
      }),
    )
    .max(12),
  script: z
    .object({
      version_id: z.uuid().nullable(),
      episodes: count,
      missing_structures: count,
      scenes: count,
      verified: count,
      failed: count,
      pending: count,
      unassigned: count,
      complete: z.boolean(),
    })
    .optional(),
});
export function studioDigest(raw: unknown) {
  let value = raw;
  const envelope = z
    .object({content: z.array(z.object({text: z.string()}))})
    .safeParse(raw);
  if (envelope.success) {
    try {
      value = JSON.parse(envelope.data.content[0]?.text ?? '');
    } catch {
      return undefined;
    }
  }
  const receipt = z
    .object({status: z.literal('completed'), result: snapshot})
    .safeParse(value);
  const result = receipt.success
    ? receipt.data.result
    : snapshot.safeParse(value).data;
  return result
    ? '当前授权范围的近期制作快照（仅本人，非全量）。已请求取消不代表已取消。需要详情时按 operation_id 回查 operation_task，禁止根据历史重发。\n' +
        JSON.stringify(result)
    : undefined;
}

const webReceipt = z.object({
  status: z.literal('completed'),
  result: z.object({
    untrusted_web_evidence: z
      .array(
        z.object({
          citation: z.string().regex(/^W[0-9a-f]{8}$/),
          title: z.string().max(240),
          url: z.url({protocol: /^https$/}).max(512),
          content: z.string().max(800),
        }),
      )
      .max(5),
  }),
});
export function webEvidence(raw: unknown) {
  const envelope = z
    .object({
      isError: z.literal(false).optional(),
      content: z.array(z.object({text: z.string()})),
    })
    .safeParse(raw);
  if (!envelope.success) return undefined;
  try {
    return webReceipt.safeParse(
      JSON.parse(envelope.data.content[0]?.text ?? ''),
    ).data?.result.untrusted_web_evidence;
  } catch {
    return undefined;
  }
}
