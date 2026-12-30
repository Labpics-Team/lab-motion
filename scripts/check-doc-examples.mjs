import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Check each standalone example as a consumer, never with the repository's src aliases.
// Fragments continuing a previous block (no package import) are not standalone programs.
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const snippets = new Map();
for (const file of pkg.files.filter(file => file.endsWith('.md'))) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/^```(typescript|ts|tsx|js|javascript)[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)) {
    const [, lang, code] = match;
    if (!code.includes(pkg.name)) continue;
    const line = text.slice(0, match.index).split('\n').length;
    const ext = lang.startsWith('j') ? 'mjs' : lang === 'tsx' ? 'tsx' : 'mts';
    const path = resolve(`${file}-${line}.${ext}`).replaceAll('\\', '/');
    snippets.set(path, { code, file, line });
  }
}
if (!snippets.size) throw new Error(`Нет примеров ${pkg.name} в документации пакета`);

const options = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, jsx: ts.JsxEmit.ReactJSX,
  allowJs: true, checkJs: true, strict: true, noImplicitAny: false, verbatimModuleSyntax: true,
  skipLibCheck: true, types: [], noEmit: true,
};
const host = ts.createCompilerHost(options);
const read = host.readFile;
host.readFile = file => snippets.get(file)?.code ?? read(file);
const program = ts.createProgram([...snippets.keys()], options, host);
let errors = 0;
for (const [path, { file, line }] of snippets) {
  const source = program.getSourceFile(path);
  if (!source) throw new Error(`Не удалось открыть пример ${file}:${line}`);
  for (const error of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
    const at = source.getLineAndCharacterOfPosition(error.start ?? 0);
    console.error(`${file}:${line + at.line + 1}:${at.character + 1} TS${error.code}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`);
    errors++;
  }
}
if (errors) throw new Error(`Ошибки в примерах ${pkg.name}: ${errors}`);
console.log(`TypeScript: ${snippets.size} примеров с импортами ${pkg.name} ${pkg.version}`);
