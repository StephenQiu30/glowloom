import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, relative, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../content/', import.meta.url));
const pageExtension = /\.mdx?$/;

async function checkDirectory(directory, numbered) {
  const entries = await readdir(directory, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory());
  const pages = new Set(folders.map((entry) => entry.name));
  const ids = new Set();
  for (const entry of entries.filter((e) => pageExtension.test(e.name))) {
    pages.add(entry.name.replace(pageExtension, ''));
    if (!numbered) continue;
    const id = entry.name.match(/^(\d{2})-/)?.[1];
    assert.ok(id && !ids.has(id), entry.name);
    ids.add(id);
  }
  const meta = JSON.parse(await readFile(join(directory, 'meta.json'), 'utf8'));
  for (const page of meta.pages ?? [])
    assert.ok(page === '...' || pages.has(page), page);
  for (const folder of folders) {
    await checkDirectory(join(directory, folder.name), true);
  }
}

test('Workspace document numbers are unique and explicit navigation resolves', async () => {
  await checkDirectory(root, false);
});

test('modular index covers all active module documents', async () => {
  const home = await readFile(join(root, 'index.mdx'), 'utf8');
  const entries = await readdir(root, { withFileTypes: true });
  const moduleDirs = entries
    .filter(
      (e) =>
        e.isDirectory() &&
        /^\d{2}-/.test(e.name) &&
        !e.name.endsWith('文档模板'),
    )
    .map((e) => e.name)
    .sort();
  assert.ok(
    moduleDirs.length > 0,
    'at least one numbered module directory must exist',
  );
  const collectFiles = async (dir, prefix) => {
    const list = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        list.push(
          ...(await collectFiles(
            join(dir, entry.name),
            `${prefix}/${entry.name}`,
          )),
        );
      } else if (pageExtension.test(entry.name)) {
        list.push(`${prefix}/${entry.name}`);
      }
    }
    return list;
  };
  for (const dir of moduleDirs) {
    const files = await collectFiles(join(root, dir), dir);
    for (const target of files) {
      assert.ok(home.includes(`](${target})`), `index.mdx missing ${target}`);
    }
  }
});

const workspace = resolve(root, '..');
const repository = dirname(workspace);
const read = (file) => readFileSync(file, 'utf8');

test('design documents have valid ownership and status frontmatter', () => {
  const moduleDirs = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{2}-/.test(e.name))
    .map((e) => e.name);
  for (const dir of moduleDirs) {
    const designDir = join(root, dir, 'design');
    if (!existsSync(designDir)) continue;
    for (const file of readdirSync(designDir)) {
      if (!pageExtension.test(file)) continue;
      const body = read(join(designDir, file));
      const header = body.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
      assert.match(header, /^owner: [a-z][a-z-]*$/m, `${dir}/design/${file}`);
      assert.match(
        header,
        /^status: (baseline|draft|accepted|migrating|active|archived)$/m,
        `${dir}/design/${file}`,
      );
    }
  }
});

function anchors(body) {
  const ids = new Set(
    [...body.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]),
  );
  for (const [, heading] of body.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const slug = heading
      .toLowerCase()
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[^\p{L}\p{N}_ -]/gu, '')
      .replaceAll(' ', '-');
    ids.add(slug);
  }
  return ids;
}

test('local Markdown destinations and design anchors resolve', () => {
  const files = [
    'README.md',
    'BACKLOG.md',
    'AGENTS.md',
    'DESIGN.md',
    ...['frontend', 'backend', 'agent', 'canvas', 'workspace'].map(
      (dir) => dir + '/AGENTS.md',
    ),
    'workspace/PROJECT.md',
    'workspace/ARCHITECTURE.md',
  ].map((file) => join(repository, file));

  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const target = join(dir, entry.name);
      if (entry.isDirectory()) walk(target);
      else if (pageExtension.test(entry.name)) files.push(target);
    }
  };
  walk(root);

  const missing = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    const body = read(file).replace(/```[\s\S]*?```/g, '');
    for (const [, raw] of body.matchAll(/\]\(([^)]+)\)/g)) {
      const target = raw.trim().split(/\s+/)[0];
      if (!target || /^(https?:|mailto:|#)/.test(target)) continue;
      const [filePart, hash] = target.split('#');
      const resolved = filePart.startsWith('/')
        ? join(workspace, 'public', filePart)
        : resolve(dirname(file), filePart);
      if (!existsSync(resolved)) {
        missing.push(`${relative(repository, file)} -> ${target}`);
        continue;
      }
      if (hash && pageExtension.test(resolved)) {
        const destAnchors = anchors(read(resolved));
        if (!destAnchors.has(hash.toLowerCase()) && !destAnchors.has(hash)) {
          missing.push(
            `${relative(repository, file)} -> ${target} (missing #${hash})`,
          );
        }
      }
    }
  }
  assert.equal(missing.length, 0, missing.join('\n'));
});
