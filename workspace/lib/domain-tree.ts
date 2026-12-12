import type { Root, Item } from 'fumadocs-core/page-tree';
import type { source } from './source';

const groups = [
  ['requirement', '需求分析'],
  ['design', '技术设计'],
  ['prd', '产品验收（PRD）'],
  ['plan', '实施计划'],
] as const;

export function readDomains(markdown: string) {
  const domains: { id: string; name: string; paths: string[] }[] = [];
  let id: string | undefined;
  let section: (typeof domains)[number] | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const anchor = line.match(/^<a id="([a-z-]+)"/);
    if (anchor) id = anchor[1];
    if (line.startsWith('## ')) {
      section = undefined;
      if (id) {
        section = { id, name: line.slice(3), paths: [] };
        domains.push(section);
        id = undefined;
      }
    }
    if (!section || !(line.startsWith('| [') || line.startsWith('跨领域规格')))
      continue;
    // Local links belong to the catalog's own requirement directory.
    for (const [, folder, file] of line.matchAll(
      /\]\((?:\.\.\/(design|prd|plan|requirement)\/)?(\d{2}-[^)#]+\.md)/g,
    ))
      section.paths.push('content/' + (folder ?? 'requirement') + '/' + file);
  }
  return domains;
}

export function domainTree(
  docs: typeof source,
  title: (page: ReturnType<typeof source.getPages>[number]) => string,
): Root {
  const pages = docs.getPages().filter((p) => !p.data.archived);
  const catalog = pages.find((p) => p.data.domains.length);
  if (!catalog) throw new Error('缺少领域索引');
  const remaining = new Map(pages.map((p) => [p.path, p]));
  function take(path: string): Item[] {
    const p = remaining.get(path);
    if (!p) return [];
    remaining.delete(path);
    return [{ type: 'page', $ref: path, name: title(p), url: p.url }];
  }
  const children: Root['children'] = [
    'content/index.mdx',
    catalog.path,
    'ARCHITECTURE.md',
    'PROJECT.md',
  ].flatMap(take);
  for (const { id, name, paths } of catalog.data.domains) {
    const childrenByType: Root['children'] = [];
    for (const [dir, label] of groups) {
      const entries = paths
        .filter((path) => path.startsWith('content/' + dir + '/'))
        .flatMap(take);
      if (entries.length)
        childrenByType.push({
          type: 'folder',
          $id: id + '-' + dir,
          name: label,
          children: entries,
        });
    }
    children.push({ type: 'folder', $id: id, name, children: childrenByType });
  }
  const sections = {
    research: '调研依据',
    operations: '运维手册',
    templates: '编写规范',
  };
  for (const [dir, name] of Object.entries(sections)) {
    const entries = [...remaining.keys()]
      .filter((p) => p.startsWith('content/' + dir + '/'))
      .sort()
      .flatMap(take);
    children.push({ type: 'folder', name, children: entries });
  }
  // Keep old navigation URLs available without repeating the catalog.
  const extra = [...remaining.keys()]
    .filter((p) => !p.includes('/00-'))
    .flatMap(take);
  if (extra.length)
    children.push({ type: 'folder', name: '待归类', children: extra });
  return { name: '织光知识库', children };
}
