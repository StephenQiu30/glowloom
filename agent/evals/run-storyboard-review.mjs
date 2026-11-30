import { readFile } from 'node:fs/promises';
import { scoreStoryboardReview } from './storyboard-review.ts';

try {
  const [gold, candidate, ...extra] = process.argv.slice(2);
  if (!gold || !candidate || extra.length)
    throw new Error('Usage: pnpm run eval:review <gold.json> <candidate.json>');
  const load = async (path) => JSON.parse(await readFile(path, 'utf8'));
  const inputs = await Promise.all([load(gold), load(candidate)]);
  console.log(JSON.stringify(scoreStoryboardReview(...inputs), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
