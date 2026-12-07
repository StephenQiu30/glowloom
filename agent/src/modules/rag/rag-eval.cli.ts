import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { RagEvaluatorService } from './rag-evaluator.service.js';
import type { RagEvalCase, RagEvalReport } from './rag.types.js';

const ragEvalCaseSchema = z.object({
  caseId: z.string().min(1),
  question: z.string().min(1),
  answerable: z.boolean(),
  expectedRefs: z.array(z.string()),
  retrievedRefs: z.array(z.string()),
  citedRefs: z.array(z.string()).optional(),
  openedRefs: z.array(z.string()).optional(),
  unauthorizedRefs: z.array(z.string()).optional(),
});

const ragEvalSuiteSchema = z.object({
  k: z.number().int().positive().optional(),
  cases: z.array(ragEvalCaseSchema),
});

export async function runRagEvalFile(filePath: string): Promise<RagEvalReport> {
  const raw = await readFile(filePath, 'utf8');
  const parsed = ragEvalSuiteSchema.parse(JSON.parse(raw));
  const evaluator = new RagEvaluatorService();
  const cases: RagEvalCase[] = parsed.cases.map((item) => ({
    caseId: item.caseId,
    question: item.question,
    answerable: item.answerable,
    expectedRefs: item.expectedRefs,
    retrievedRefs: item.retrievedRefs,
    ...(item.citedRefs ? { citedRefs: item.citedRefs } : {}),
    ...(item.openedRefs ? { openedRefs: item.openedRefs } : {}),
    ...(item.unauthorizedRefs
      ? { unauthorizedRefs: item.unauthorizedRefs }
      : {}),
  }));
  return evaluator.evaluate(cases, parsed.k ?? 6);
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const inputPath = process.argv[2];
  if (!inputPath) {
    process.stderr.write(
      'Usage: node dist/src/modules/rag/rag-eval.cli.js <cases.json>\n',
    );
    process.exitCode = 1;
  } else {
    void runRagEvalFile(inputPath)
      .then((report) => {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      })
      .catch((error: unknown) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      });
  }
}
