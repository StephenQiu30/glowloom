import { readFile } from 'node:fs/promises';
import { scoreScriptFacts } from './script-facts.ts';
import { scoreScriptParse } from './script-parse-quality.ts';

try {
  const [referenceFile, candidateFile, ...extra] = process.argv.slice(2);
  if (!referenceFile || !candidateFile || extra.length)
    throw new Error('Usage: pnpm run eval:parse <gold.json> <candidate.json>');
  const [gold, candidate] = await Promise.all(
    [referenceFile, candidateFile].map(async (path) =>
      JSON.parse(await readFile(path, 'utf8')),
    ),
  );
  const structure = scoreScriptParse(gold, candidate);
  const storyFacts =
    Object.hasOwn(gold, 'facts') || Object.hasOwn(candidate, 'facts')
      ? scoreScriptFacts(gold, candidate)
      : undefined;
  console.log(JSON.stringify({ structure, storyFacts }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
