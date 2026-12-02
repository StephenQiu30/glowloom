import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

const workspace = new URL('../', import.meta.url);

test('standalone docs prevent negotiated cache mixing and serve original Markdown', async (t) => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('.next/standalone/', workspace),
    env: { ...process.env, HOSTNAME: '0.0.0.0', PORT: String(port) },
    stdio: 'inherit',
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
  });
  const get = (path, accept = '*/*') =>
    fetch(`http://127.0.0.1:${port}${encodeURI(path)}`, {
      headers: { accept },
    });
  let html;
  for (let attempt = 0; ; attempt++) {
    try {
      html = await get('/docs/architecture', 'text/html');
      break;
    } catch (error) {
      if (attempt === 79 || child.exitCode !== null) throw error;
      await setTimeout(100);
    }
  }
  const markdown = await get('/docs/architecture', 'text/markdown');
  assert.match(html.headers.get('content-type'), /^text\/html/);
  assert.match(markdown.headers.get('content-type'), /^text\/markdown/);
  for (const response of [html, markdown]) {
    assert.equal(response.status, 200);
    const vary = response.headers.get('vary').toLowerCase().split(/,\s*/);
    if (!vary.includes('accept')) {
      assert.match(response.headers.get('cache-control'), /\bprivate\b/i);
      assert.match(response.headers.get('cache-control'), /\bno-store\b/i);
    }
    for (const field of [
      'rsc',
      'next-router-state-tree',
      'next-router-prefetch',
      'next-router-segment-prefetch',
    ]) {
      assert.ok(vary.includes(field), `missing ${field} in Vary: ${vary}`);
    }
  }
  await html.arrayBuffer();
  const processed = await markdown.text();
  const direct = await get('/llms.mdx/docs/architecture.md');
  assert.equal(direct.status, 200);
  assert.equal(await direct.text(), processed);

  const topic = 'design/45-Workspace官方Fumadocs设计.md';
  for (const [url, file] of [
    ['/docs/architecture.md', 'ARCHITECTURE.md'],
    ['/docs.md', 'content/index.mdx'],
    [`/docs/${topic}`, `content/${topic}`],
  ]) {
    const original = await get(url);
    assert.equal(original.status, 200);
    assert.match(original.headers.get('content-type'), /^text\/markdown/);
    assert.deepEqual(
      Buffer.from(await original.arrayBuffer()),
      await readFile(new URL(file, workspace)),
    );
  }
  assert.equal((await get('/docs/nonexistent.md')).status, 404);
  for (const path of ['/llms.txt', '/llms-full.txt']) {
    const index = await get(path);
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /^text\/plain/);
    assert.match(await index.text(), /architecture/);
  }
});
