// Public research is available without a user command. Never send hidden
// context, quoted passages, identifiers or credentials to the search provider.
export function allowsResearch(goal: string) {
  return !/(?:别|不要|不许|禁止|无需|不必|不用|不允许|请勿|不能|不)(?:再|去|使用|进行)?(?:联网|上网|外搜|搜索网页|搜索网络)|只(?:用|查|参考|依据)(?:本地|项目|剧本)|\b(?:offline|no web|do not browse)\b/iu.test(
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
      /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`|https?:\/\/\S+|@\S+|\S+@\S+/gu,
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
