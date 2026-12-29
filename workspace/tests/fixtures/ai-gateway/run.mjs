// Manual research fixture. This compares observed package behavior, not product readiness.
import assert from 'node:assert/strict';
import { execFileSync, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const here = import.meta.dirname;
const assertGlobal = process.argv.includes('--assert-global');
assert.ok(
  process.argv.slice(2).every((arg) => arg === '--assert-global'),
  'Usage: node run.mjs [--assert-global]',
);
const backend = resolve(here, '../../../../backend');
const cmd = (program, args, cwd) =>
  execFileSync(program, args, { cwd, stdio: 'inherit', timeout: 180000 });
cmd(
  'go',
  ['test', '-mod=readonly', '-count=1', '-v', join(here, 'limits_test.go')],
  backend,
);
const tmp = await realpath(await mkdtemp('/tmp/glowloom-igw-'));
const socket = join(tmp, 'redis.sock');
const worker = join(tmp, 'replica.mjs');
const output = {};
let database;

function receive(child) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => fail(Error('replica timeout')), 15000);
    function clear() {
      clearTimeout(timeout);
      child.off('error', fail);
      child.off('exit', exit);
      child.off('message', read);
    }
    function exit(code) {
      fail(Error('replica exited: ' + code));
    }
    function fail(error) {
      clear();
      reject(error);
    }
    function read(data) {
      clear();
      if (data.error) reject(Error(data.error));
      else resolve(data);
    }
    child.once('error', fail);
    child.once('exit', exit);
    child.once('message', read);
  });
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  const kill = setTimeout(() => child.kill('SIGKILL'), 2000);
  try {
    if (child.connected) child.send({ path: 'stop' });
    else child.kill('SIGTERM');
    await done;
  } finally {
    clearTimeout(kill);
  }
}

async function pair(name, run) {
  const children = [0, 1].map(() =>
    fork(worker, [name, socket], { cwd: tmp, env: { PATH: process.env.PATH } }),
  );
  try {
    const ready = await Promise.all(children.map(receive));
    for (const init of ready)
      assert.equal(
        init.version,
        '5.12.8',
        'recheck the actual platform adapter',
      );
    const send =
      (child) =>
      async (path, count = 1, other = false) => {
        const message = receive(child);
        child.send({ path, count, other });
        return message;
      };
    output[name] = await run(...children.map(send));
    console.log(name, JSON.stringify(output[name]));
  } finally {
    await Promise.all(children.map(stop));
  }
}

async function shared(profile) {
  await pair(profile, async (a, b) => {
    if (profile === 'subject')
      assert.deepEqual((await b('/v1/b?unauth=1')).status, [401]);
    const batch = await Promise.all([a('/v1/a', 120), b('/v1/b', 120)]);
    const codes = batch.flatMap((r) => r.status);
    const denied = profile === 'default' ? 500 : 429;
    assert.equal(codes.filter((s) => s === 200).length, 10);
    assert.equal(codes.filter((s) => s === denied).length, 230);
    assert.equal(batch[0].hits + batch[1].hits, 10);
    const again = await b('/v1/a');
    assert.deepEqual(again.status, [denied]);
    assert.ok(Number(again.retry) > 0);
    const other = await b('/v1/b', 1, true);
    assert.deepEqual(other.status, [200]);
    await b('disconnect');
    const lost = await b('/v1/a', 1, true);
    assert.equal(lost.hits, other.hits);
    assert.deepEqual(lost.status, [profile === 'subject' ? 503 : 500]);
    return { accepted: 10, rejected: 230, denied, storageLost: lost.status[0] };
  });
}
async function probes() {
  await pair('throttler', async (a, b) => {
    const batch = await Promise.all([a('/v1/a', 11), b('/v1/a', 11)]);
    for (const result of batch) {
      assert.equal(result.hits, 10);
      assert.equal(result.status.filter((s) => s === 200).length, 10);
      assert.equal(result.status.filter((s) => s === 429).length, 1);
    }
    assert.deepEqual((await a('/v1/b')).status, [200]);
    return { accepted: 20, rejected: 2, otherRoute: 200 };
  });
  for (const profile of ['default', 'mapped', 'subject']) await shared(profile);
  await pair('route', async (a, b) => {
    const request = (code) => a('/invoke?target=A&code=' + code);
    for (const code of [429, 429, 200])
      assert.deepEqual((await request(code)).status, [code]);
    assert.deepEqual((await request(500)).status, [500]);
    assert.deepEqual((await request(500)).status, [503]);
    const same = await a('/invoke?target=H');
    assert.deepEqual(same.status, [503]);
    assert.equal(same.hits, 5);
    assert.deepEqual((await b('/invoke?target=A')).status, [200]);
    await delay(950);
    const recovered = await a('/invoke?target=A&slow=1', 20);
    const accepted = recovered.status.filter((x) => x === 200).length;
    assert.equal(accepted, recovered.hits - same.hits);
    assert.equal(
      accepted + recovered.status.filter((x) => x === 503).length,
      20,
    );
    assert.ok(recovered.peak > 0);
    assert.deepEqual((await request(200)).status, [200]);
    return {
      samePathH: 503,
      otherProcessA: 200,
      accepted,
      peak: recovered.peak,
      singleProbe: recovered.peak === 1,
    };
  });
  await pair('outbound', async (a, b) => {
    for (const x of await Promise.all([a('fail'), b('fail')]))
      assert.deepEqual(x, {
        failures: 2,
        blocked: 'EOPENBREAKER',
        backup: 'H',
      });
    await delay(1200);
    const result = await Promise.all([a('recover', 10), b('recover', 10)]);
    for (const r of result) {
      assert.equal(r.entered + r.blocked, 10);
      assert.equal(r.succeeded, r.entered);
      assert.ok(r.entered <= 1);
      assert.equal(r.closed, r.entered === 1);
    }
    const accepted = result.reduce((sum, r) => sum + r.entered, 0);
    assert.ok(accepted > 0, 'no recovery probe reached the upstream');
    return {
      enteredPerReplica: result.map((r) => r.entered),
      accepted,
      globalSingleProbe: accepted === 1,
    };
  });
  await pair('health', async (a, b) => {
    const ready = async (request, expected, code) => {
      const result = await request('/readyz');
      assert.deepEqual(result.status, [code]);
      assert.equal(result.health, expected);
      assert.deepEqual((await request('/healthz')).status, [200]);
    };
    await ready(a, 'ok', 200);
    await a('degrade');
    await ready(a, 'degraded', 200);
    await a('disconnect');
    await ready(a, 'error', 503);
    await ready(b, 'ok', 200);
    return { ready: [200, 200, 503], live: 200, unaffected: 200 };
  });
}
try {
  await copyFile(join(here, 'manifest.json'), join(tmp, 'package.json'));
  for (const file of ['pnpm-lock.yaml', 'replica.mjs'])
    await copyFile(join(here, file), join(tmp, file));
  cmd('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], tmp);
  database = spawn(
    'redis-server',
    [
      '--port',
      '0',
      '--unixsocket',
      socket,
      '--unixsocketperm',
      '700',
      '--save',
      '',
      '--appendonly',
      'no',
      '--dir',
      tmp,
    ],
    { cwd: tmp, stdio: ['ignore', 'ignore', 'inherit'] },
  );
  await once(database, 'spawn');
  for (let i = 0; !(await stat(socket).catch(() => null))?.isSocket(); i++) {
    if (database.exitCode !== null || i > 100)
      throw Error('temporary Redis failed to start');
    await delay(40);
  }
  await probes();
  const met = output.outbound.globalSingleProbe;
  console.log('R6 global single-probe requirement:', met ? 'MET' : 'NOT MET');
  if (assertGlobal && !met) process.exitCode = 2;
} finally {
  if (database?.pid) await stop(database);
  await rm(tmp, { recursive: true, force: true });
}
