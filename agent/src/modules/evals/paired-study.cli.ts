import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir, open, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {digest, register, sha} from '@/modules/evals/paired-study.helper.js';
import {prepare, type BlindKey} from '@/modules/evals/paired-review.helper.js';
import {scoreStudy} from '@/modules/evals/paired-score.helper.js';

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function verify(dir: string, value: string) {
  const name = sha.parse(value);
  const file = await open(
    join(dir, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size === 0) throw Error('unavailable artifact');
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({autoClose: false}))
      hash.update(chunk);
    if (hash.digest('hex') !== name) throw Error('artifact changed');
  } finally {
    await file.close();
  }
}

async function verifyFiles(dir: string, control: BlindKey) {
  const {study} = control;
  const refs = new Set<string>([
    study.sampleSizeBasis,
    study.candidate.build,
    study.reference.build,
    study.candidate.settings,
    study.reference.settings,
  ]);
  for (const p of control.study.problems) {
    refs.add(p.input);
    refs.add(p.instructions);
    refs.add(p.rights);
    for (const h of p.truth?.evidence ?? []) refs.add(h);
  }
  for (const r of control.records) {
    refs.add(r.trace);
    if (r.artifact) refs.add(r.artifact);
    for (const h of r.response?.evidence ?? []) refs.add(h);
  }
  for (const h of refs) await verify(dir, h);
}

async function save(path: string, body: unknown) {
  await writeFile(path, JSON.stringify(body, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
}

export async function pairedCLI(args: string[]) {
  const [command, ...paths] = args;
  if (command === 'lock' && paths.length === 1) {
    const {digest: locked, study} = register(await json(paths[0]!));
    return {
      locked,
      scope: study.scope,
      track: study.track,
      problems: study.problems.length,
    };
  }
  if (command === 'prepare' && paths.length === 5) {
    const [plan, locked, records, blobs, dir] = paths as [
      string,
      string,
      string,
      string,
      string,
    ];
    const [raw, submissions] = await Promise.all([json(plan), json(records)]);
    const kit = prepare(raw, locked, submissions);
    await verifyFiles(blobs, kit.control);
    await mkdir(dir, {mode: 0o700});
    await save(join(dir, 'private.json'), kit.control);
    for (const [i, form] of kit.packets.entries()) {
      const answers = form.delivery.flatMap(d =>
        d.outputs
          .filter(x => x.artifact)
          .map(o => ({
            code: o.code,
            grades: Array.from({length: o.delivered}, (_, j) => ({
              grade: null,
              locator: 'item-' + (j + 1),
            })),
            checks: {
              story: null,
              appearance: null,
              motion: null,
              sound: null,
              captions: null,
            },
            editAdopted: null,
            filmUsable: null,
          })),
      );
      await save(join(dir, 'packet-' + (i + 1) + '.json'), {
        ...form,
        form: {
          reviewer: form.reviewer,
          packet: form.packet,
          independent: false,
          answers,
        },
      });
    }
    return {commitment: kit.commitment, locked, packets: kit.packets.length};
  }
  if (command === 'score' && paths.length >= 6) {
    const [file, locked, commitment, blobs, ...forms] = paths;
    const [raw, answers] = await Promise.all([
      json(file!),
      Promise.all(forms.map(json)),
    ]);
    const control = raw as BlindKey;
    if (digest(control) !== commitment || digest(control.study) !== locked)
      throw Error('changed registration');
    const report = scoreStudy(control, commitment, answers);
    await verifyFiles(blobs!, control);
    return report;
  }
  throw Error('arguments');
}

if (import.meta.main) {
  try {
    const out = await pairedCLI(process.argv.slice(2));
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    if (
      'verdict' in out &&
      out.verdict !== 'meets' &&
      out.verdict !== 'exercise'
    )
      process.exitCode = 1;
  } catch {
    process.stderr.write(
      'Paired study rejected. Verify registration, evidence hashes and independent forms.\nUsage: eval:paired lock plan | prepare plan lock records blobs new-dir | score private lock commitment blobs form1 form2 [...]\n',
    );
    process.exitCode = 2;
  }
}
