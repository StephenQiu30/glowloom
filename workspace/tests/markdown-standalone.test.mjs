import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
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

  const catalog = await get('/docs');
  assert.equal(catalog.status, 200);
  assert.match(await catalog.text(), /02 · Agent 运行时/);
  const oldPlan = await get(
    '/docs/02-Agent运行时/plan/04-Agent感知模块实施计划',
  );
  assert.equal(oldPlan.status, 200);
  assert.match(await oldPlan.text(), /#plan-49/);
  const plan = await get(
    '/docs/02-Agent运行时/plan/03-Agent执行链路解耦与任务恢复实施计划',
  );
  assert.equal(plan.status, 200);
  const body = await plan.text();
  for (const id of [49, 50, 52]) assert.ok(body.includes(`id="plan-${id}"`));
  const search = await get('/api/search?query=感知模块');
  assert.equal(search.status, 200);
  const results = await search.text();
  assert.ok(results.includes('Agent意图识别与工具调用及任务编排'));
  assert.match(results, /prd\/04-Agent/);
  assert.doesNotMatch(results, /prd\/07-Agent/);
  const merged = await get(
    '/docs/02-Agent运行时/prd/04-Agent意图识别与工具调用及任务编排',
  );
  const htmlBody = await merged.text();
  assert.match(htmlBody, /<h1[^>]*>Agent意图识别与工具调用及任务编排<\/h1>/);
  for (const id of ['PER', 'DEC', 'EXEC']) {
    assert.ok(htmlBody.includes('AC-' + id + '-01 · BR-' + id + '-01'));
  }
  assert.doesNotMatch(htmlBody, /待归类/);
  assert.doesNotMatch(results, /plan\/04-Agent/);

  const archive = '/docs/11-运维与治理/03-架构治理台账';
  const historical = await get(archive);
  assert.equal(historical.status, 200);
  assert.match(await historical.text(), /d52b168d9/);
  const historicalSearch = await get('/api/search?query=架构治理台账');
  assert.equal(historicalSearch.status, 200);
  assert.doesNotMatch(await historicalSearch.text(), /11-运维与治理\/03-/);

  const gatewayTopic = '01-AI网关/research/01-Magpie与织光AI网关路由调研';
  const gatewayResearch = await get('/docs/' + gatewayTopic);
  assert.equal(gatewayResearch.status, 200);
  const gatewayHtml = await gatewayResearch.text();
  assert.match(gatewayHtml, /调研与依据/);
  assert.match(gatewayHtml, /id="gw-lab"/);
  for (const file of [
    'run.mjs',
    'replica.mjs',
    'limits_test.go',
    'manifest.json',
  ]) {
    const fixture = 'workspace/tests/fixtures/ai-gateway/' + file;
    assert.ok(
      [...gatewayHtml.matchAll(/href="(https:\/\/github\.com\/[^"]+)"/g)].some(
        ([, href]) => href.endsWith('/' + fixture),
      ),
      'Missing repository link for ' + fixture,
    );
  }
  const gatewaySearch = await get('/api/search?query=Magpie');
  assert.equal(gatewaySearch.status, 200);
  const gatewayResults = await gatewaySearch.text();
  assert.ok(
    gatewayResults.includes(gatewayTopic) ||
      gatewayResults.includes(encodeURI(gatewayTopic)),
  );

  const topic = '04-Go核心服务/design/05-Workspace官方Fumadocs设计.md';
  for (const [url, file] of [
    ['/docs/architecture.md', 'ARCHITECTURE.md'],
    ['/docs.md', 'content/index.mdx'],
    [archive + '.md', 'content/11-运维与治理/03-架构治理台账.md'],
    [`/docs/${topic}`, `content/${topic}`],
    [`/docs/${gatewayTopic}.md`, `content/${gatewayTopic}.md`],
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
    const text = (await index.text()).replace(
      /(?:%[0-9A-F]{2})+/gi,
      decodeURIComponent,
    );
    assert.match(text, /architecture/);
    assert.doesNotMatch(text, /^# .*\(\/docs\/11-运维与治理\/03-/m);
    if (path === '/llms.txt') {
      const gateway = text
        .split('- AI 网关\n')[1]
        ?.split('\n- Agent 运行时')[0];
      assert.ok(gateway?.includes('  - 调研与依据\n'));
      assert.ok(gateway.includes(`/docs/${gatewayTopic}.md`));
      const agent = text
        .split('- Agent 运行时\n')[1]
        ?.split('\n- Canvas 画布服务')[0];
      assert.ok(agent);
      assert.deepEqual(
        Array.from(agent.matchAll(/^  - ([^\n]+)/gm), (match) => match[1]),
        ['需求分析', '技术设计', '产品验收（PRD）', '实施计划'],
      );
      assert.doesNotMatch(agent, /\[\d{2}[.-]/);
      assert.match(text, /Pi架构与技术选型设计/);
      assert.ok(text.includes('/docs/architecture.md'));
      assert.match(text, /docs\/02-Agent运行时\/prd\/04-[^)]+\.md\)/);
      assert.doesNotMatch(
        text,
        /docs\/(?:02-Agent运行时\/(?:plan\/04-|prd\/07-)|11-运维与治理\/03-|research\/01-)/,
      );
    }
  }
});

test('every topic renders with working internal links and fragment targets', async () => {
  const content = new URL('content/', workspace);
  const topics = (await readdir(content, { recursive: true })).filter((path) =>
    path.endsWith('.md'),
  );
  const routes = [
    '/docs',
    '/docs/project',
    '/docs/architecture',
    ...topics.map((path) => '/docs/' + path.slice(0, -3)),
  ];
  const anchors = new Map();
  const links = [];
  for (const route of routes) {
    const html = await readFile(
      new URL('.next/server/app' + route + '.html', workspace),
      'utf8',
    );
    assert.ok(!html.includes('id="__next_error__"'), route);
    anchors.set(
      route,
      new Set(Array.from(html.matchAll(/ id="([^"]+)"/g), (m) => m[1])),
    );
    for (const [, href] of html.matchAll(/<a [^>]*href="([^"]+)"/g)) {
      if (/^[a-z][a-z\d+.-]*:/i.test(href)) continue;
      const target = new URL(href, 'https://workspace.test' + route);
      if (
        target.origin !== 'https://workspace.test' ||
        target.pathname === '/' ||
        target.pathname.startsWith('/design/')
      )
        continue;
      links.push([
        route,
        decodeURI(target.pathname),
        decodeURIComponent(target.hash.slice(1)),
      ]);
    }
  }
  for (const [from, to, id] of links) {
    assert.ok(anchors.has(to), from + ' → ' + to);
    if (id) assert.ok(anchors.get(to).has(id), from + ' → ' + to + '#' + id);
  }
});
