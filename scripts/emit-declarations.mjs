/**
 * emit-declarations.mjs — по-файловый эмит деклараций через
 * ts.transpileDeclaration (без чекера): O(файла) по памяти, устраняет класс
 * heap-обрывов DTS-бандлинга. Верность гарантирована контрактом
 * `isolatedDeclarations` (tsconfig) + гейтом `pnpm typecheck`: каждый экспорт
 * аннотирован явно, поэтому одинокий файл транспилируется в тот же d.ts, что
 * выдал бы полный чекер.
 *
 * У каждой точки входа остаётся свой формат декларации. Полное дерево типов
 * лежит в .d.cts. Из ESM его можно реэкспортировать и в Node16, обратный
 * переход (require ESM) доступен не всем поддерживаемым версиям Node.
 */

import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import ts from 'typescript';

const SRC = 'src';
const OUT = 'dist';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const entries = new Set(Object.values(pkg.exports).map(entry => entry.import?.types));

const OPTIONS = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  verbatimModuleSyntax: false,
  isolatedDeclarations: true,
  // Внутренние hooks не обещают потребителю имена, переименованные runtime-сборкой.
  stripInternal: true,
};

/** Относительные .js-спецификаторы → .cjs (для require-ветки деклараций). */
function toCjsSpecifiers(declaration) {
  return declaration.replace(/(["'])((?:\.\.?\/)[^"']*)\.js\1/g, (_m, q, p) => `${q}${p}.cjs${q}`);
}

function* walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(file);
    else if (entry.name.endsWith('.ts')) yield file;
  }
}

let emitted = 0;
const failures = [];
for (const file of walk(SRC)) {
  const source = readFileSync(file, 'utf8');
  const result = ts.transpileDeclaration(source, {
    compilerOptions: OPTIONS,
    fileName: file,
    reportDiagnostics: true,
  });
  if (result.diagnostics !== undefined && result.diagnostics.length > 0) {
    for (const diagnostic of result.diagnostics) {
      failures.push(`${file}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    }
    continue;
  }
  const declaration = result.outputText;
  if (declaration.trim() === '') {
    failures.push(`${file}: пустая декларация`);
    continue;
  }
  const base = join(OUT, relative(SRC, file)).replace(/\.ts$/, '');
  mkdirSync(dirname(base), { recursive: true });
  // All public exports are named. Both loaders see the same declarations,
  // including their JSDoc and the identity of imported types.
  const path = './' + base.replaceAll('\\', '/') + '.d.ts';
  if (entries.has(path)) {
    if (/\bexport\s+(default\b|=)/.test(declaration)) throw Error('Expected named exports in ' + file);
    writeFileSync(path, `export * from './${basename(base)}.cjs';\n`);
  }
  writeFileSync(`${base}.d.cts`, toCjsSpecifiers(declaration));
  emitted++;
}

if (failures.length > 0) {
  console.error('emit-declarations: FAIL');
  for (const failure of failures) console.error('  ' + failure);
  process.exit(1);
}
console.log(`emit-declarations: OK — ${emitted} деклараций, ${entries.size} публичных входов`);
