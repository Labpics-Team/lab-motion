import { deepStrictEqual } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { measureEsmTransfer } from './size-gate.mjs';

// Only published declarations participate. Follow re-exports, including aliases
// such as `export type { SomeClass }` that erase an otherwise real value.
function declarations(pkg) {
  const paths = Object.values(pkg.exports).map(entry => entry.import.types);
  const program = ts.createProgram(paths, { module: ts.ModuleKind.NodeNext, types: [], skipLibCheck: true });
  const checker = program.getTypeChecker();
  return path => {
    const file = program.getSourceFile(path);
    const runtime = [], typeOnly = [];
    for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(file))) {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      if (!target.declarations?.length) throw new Error(`${path}: unresolved export ${symbol.name}`);
      const value = (target.flags & ts.SymbolFlags.Value) && !checker.getTypeOnlyAliasDeclaration(symbol);
      (value ? runtime : typeOnly).push(symbol.name);
    }
    return { runtime: runtime.sort(), typeOnly: typeOnly.sort() };
  };
}

export async function emitApiManifest() {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const exportsOf = declarations(pkg);
  const require = createRequire(import.meta.url);
  const entries = {};
  for (const [key, entry] of Object.entries(pkg.exports)) {
    const specifier = pkg.name + key.slice(1);
    const names = exportsOf(entry.import.types);
    deepStrictEqual(Object.keys(await import(specifier)).sort(), names.runtime, `${specifier}: ESM vs declarations`);
    deepStrictEqual(Object.keys(require(specifier)).sort(), names.runtime, `${specifier}: CJS vs declarations`);
    const { gzBytes } = measureEsmTransfer(entry.import.default, process.cwd());
    entries[key] = { ...names, esmGzipBytes: gzBytes };
  }
  // JSON drops callable helpers (including easing evaluators), retaining CSS and numeric tokens.
  const tokens = await import(`${pkg.name}/tokens`);
  const manifest = { format: 1, name: pkg.name, version: pkg.version, entries, tokens };
  writeFileSync('dist/api-manifest.json', JSON.stringify(manifest) + '\n');
}
