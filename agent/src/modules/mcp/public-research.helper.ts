import {z} from 'zod';

// Public research is available without a user command. Never send hidden
// context, quoted passages, identifiers or credentials to the search provider.
export function allowsResearch(goal: string) {
  return !/(?:别|不要|不许|禁止|无需|不必|不用|不允许|请勿|不能|不)\s*(?:再|去|使用|进行|在网上|对外|向外|用外部)?\s*(?:联网|上网|外搜|搜索|查网|外传|发给第三方|检索|查外部)|只(?:用|查|参考|依据|根据|看|基于)(?:本地|项目|剧本|内部)|保密|私密|机密|未公开|不公开|不得外传|\b(?:offline|no (?:web|internet|search)|(?:do not|don't|never) (?:browse|search|use the internet))\b/iu.test(
    goal,
  );
}

export function publicResearchTopic(goal: string, input: unknown) {
  if (
    !input ||
    typeof input !== 'object' ||
    !('query' in input) ||
    typeof input.query !== 'string'
  )
    return false;
  const query = input.query;
  if (
    !allowsResearch(goal) ||
    query.length > 96 ||
    !query.trim() ||
    /(?:\d{7}|sk-|token|bearer|密码|密钥|剧本原文|保密|私密)/iu.test(query)
  )
    return false;
  const publicText = goal
    .replace(
      /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|(?:sk-|token[=:]|bearer\s+|密钥[：:]|密码[：:])\S+|‘[^’]*’|'[^']*'|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`|https?:\/\/\S+|@\S+|\S+@\S+/giu,
      ' ',
    )
    .toLowerCase();
  const words = query.toLowerCase().trim().split(/\s+/u);
  return (
    words.length <= 10 &&
    words.every(
      word => /^[\p{L}\p{N}·-]{2,20}$/u.test(word) && publicText.includes(word),
    )
  );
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
