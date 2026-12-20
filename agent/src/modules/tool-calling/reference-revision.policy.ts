export interface ReferenceRevisionChoice {
  policy: 'latest' | 'fixed';
  question?: string;
  refreshed?: string;
}

// Refresh permission never comes from quoted material, a method or an
// auto-generated summary. It is restricted to the same read-only references.
export function referenceRevisionChoice(
  author: string,
): ReferenceRevisionChoice | undefined {
  const text = author
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|\x60[^\x60]*\x60/gu, '')
    .replace(/\s+/gu, '');
  if (
    /(?:不(?:允许|可以|同意|要|能|得|许)?|禁止|不能|别)[^，。；！？]{0,12}最新/u.test(
      text,
    )
  )
    return {policy: 'fixed'};
  if (
    /(?:固定|仅(?:用|看|限)|只(?:能)?(?:看|读|用|查|复查)|坚持|锁定|按)(?:之前的|指定的|原来(?:的)?|第)?(?:旧版|原版|原版本|旧版本|原修订|版本[0-9]+|[0-9]+版)|(?:不要|不得|不许|禁止|不能|不允许|别|不)(?:再|自动|自行|改|换)?(?:使用|改用|切换到|读|用|查看|更新到|读取|复查)?最新/u.test(
      text,
    )
  )
    return {policy: 'fixed'};
  if (
    /(?:允许|可以|同意|请|直接)(?:你|改为|改|采用|使用|按|用|查看|读取|重新|读|查阅|复查|切换到|更新到|看|复核|节点的|画布的|当前|的){0,5}最新(?:版本|版|修订)|按最新(?:版本|版|修订)(?:重新|再)?(?:检查|复查|核对|审阅|读取)/u.test(
      text,
    ) &&
    !/[?？]/u.test(text)
  )
    return {policy: 'latest'};
  return;
}
