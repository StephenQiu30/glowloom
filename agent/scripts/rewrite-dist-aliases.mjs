import {readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const distSrcRoot = path.join(packageRoot, 'dist', 'src');

function rewriteSpecifiers(filePath) {
  const source = readFileSync(filePath, 'utf8');
  if (!source.includes('@/')) return false;

  const sf = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const replacements = [];
  const fileDir = path.dirname(filePath);

  const rewriteLiteral = node => {
    if (!node.text.startsWith('@/')) return;
    const targetAbs = path.join(distSrcRoot, node.text.slice(2));
    let rel = path.relative(fileDir, targetAbs).split(path.sep).join('/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    const start = node.getStart(sf) + 1;
    const end = node.getEnd() - 1;
    replacements.push({start, end, text: rel});
  };

  const visit = node => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      rewriteLiteral(node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      rewriteLiteral(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (replacements.length === 0) return false;
  replacements.sort((a, b) => b.start - a.start);
  let output = source;
  for (const r of replacements) {
    output = output.slice(0, r.start) + r.text + output.slice(r.end);
  }
  writeFileSync(filePath, output, 'utf8');
  return true;
}

const files = readdirSync(distSrcRoot, {encoding: 'utf8', recursive: true})
  .filter(file => file.endsWith('.js'))
  .sort();

let rewritten = 0;
for (const file of files) {
  if (rewriteSpecifiers(path.join(distSrcRoot, file))) {
    rewritten += 1;
  }
}
if (rewritten > 0) {
  process.stdout.write(
    `Rewrote @/ path aliases in ${rewritten} emitted JS file(s).\n`,
  );
}
