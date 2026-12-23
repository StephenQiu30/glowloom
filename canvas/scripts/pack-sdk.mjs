import {execFileSync} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Build the same public subpaths from the same compiled modules as file:../canvas.
// Only the standalone distribution excludes the server and product RPC surface.
const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const {name, version, type, peerDependencies, peerDependenciesMeta} = manifest;
const entries = [
  './editor',
  './react',
  './sync',
  './sync/react',
  './sync/hocuspocus',
  './sync/server',
];
const dependencies = Object.fromEntries(
  Object.entries(manifest.dependencies).filter(
    ([id]) => id.startsWith('@tiptap/') || id === 'zod',
  ),
);
dependencies['@tiptap/suggestion'] = dependencies['@tiptap/core'];
const sdk = {
  name,
  version,
  type,
  private: true,
  exports: Object.fromEntries(entries.map(id => [id, manifest.exports[id]])),
  dependencies,
  peerDependencies: {...peerDependencies, yjs: manifest.dependencies.yjs},
  peerDependenciesMeta,
};
const output = resolve(process.argv[2] ?? join(root, 'artifacts'));
const staging = await mkdtemp(join(tmpdir(), 'glowloom-canvas-sdk-'));
try {
  await mkdir(output, {recursive: true});
  for (const file of [
    'canvas-sources.md',
    'infinite-canvas.txt',
    'dist/editor',
    'dist/server/hocuspocus.js',
    'dist/server/hocuspocus.d.ts',
    ...['canonical', 'layer-board', 'model', 'rich-text-schema'].flatMap(id => [
      'dist/document/' + id + '.js',
      'dist/document/' + id + '.js.map',
    ]),
  ])
    await cp(join(root, file), join(staging, file), {recursive: true});
  await writeFile(
    join(staging, 'package.json'),
    JSON.stringify(sdk, null, 2) + '\n',
  );
  const readme = await readFile(join(root, 'README.md'), 'utf8');
  const guide = readme.slice(
    readme.indexOf('## 浏览器编辑器 SDK'),
    readme.indexOf('### 为织光现有画布加功能'),
  );
  await writeFile(
    join(staging, 'README.md'),
    '# Glowloom Canvas\n\n[源码与许可](./canvas-sources.md)\n\n' + guide,
  );
  const packed = execFileSync(
    'pnpm',
    ['pack', '--pack-destination', output, '--json'],
    {cwd: staging, encoding: 'utf8'},
  );
  console.log(JSON.parse(packed).filename);
} finally {
  await rm(staging, {recursive: true, force: true});
}
