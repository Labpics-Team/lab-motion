import { deepStrictEqual } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { createMarkdownRenderer, disposeMdItInstance } from 'vitepress';
import { parseErrorCatalog } from './check-error-catalog.mjs';
import { measureEsmTransfer, measureScenario } from './size-gate.mjs';

const text = parts => ts.displayPartsToString(parts).replace(/\r\n/g, '\n').trim();
const list = items => items.length ? items : undefined;
const local = node => !relative('dist', node.getSourceFile().fileName).startsWith('..');
const visible = node => local(node) && !ts.isPrivateIdentifier(node.name ?? node) &&
  !(ts.getCombinedModifierFlags(node) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected));

// Use symbol identity, not spelling: root MotionValue and driver MotionValue are unrelated.
function declarations(pkg) {
  const paths = Object.values(pkg.exports).map(entry => entry.import.types);
  const program = ts.createProgram(paths, { module: ts.ModuleKind.NodeNext, strict: true, types: [], skipLibCheck: true });
  const checker = program.getTypeChecker();
  const resolve = s => s?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const exportsOf = path => checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(path)));
  const publicNames = new Map();
  for (const [key, entry] of Object.entries(pkg.exports)) {
    for (const symbol of exportsOf(entry.import.types)) {
      const target = resolve(symbol);
      if (!target.declarations?.length) throw new Error(`${key}: unresolved export ${symbol.name}`);
      if (!publicNames.has(target)) publicNames.set(target, { key, name: symbol.name });
    }
  }

  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  function describe(target, name, runtime) {
    const references = new Map();
    const notes = new Set();
    // Expand non-importable helpers in place. Keep the union branches and `never`
    // exclusions that would be lost by flattening an options type to its keys.
    function print(node) {
      const result = ts.transform(node, [context => {
        const visit = child => {
          if (ts.isTypeReferenceNode(child)) {
            const symbol = resolve(checker.getSymbolAtLocation(child.typeName));
            const ref = publicNames.get(symbol);
            if (ref) {
              if (symbol !== target) references.set(`${ref.key}:${ref.name}`, ref);
              return ts.factory.updateTypeReferenceNode(child, ts.factory.createIdentifier(ref.name),
                ts.visitNodes(child.typeArguments, visit));
            }
            const decl = symbol?.declarations?.[0];
            if (decl && local(decl)) {
              if (ts.isInterfaceDeclaration(decl)) return ts.factory.createTypeLiteralNode(ts.visitNodes(decl.members, visit));
              if (ts.isTypeAliasDeclaration(decl)) {
                const hint = doc(symbol);
                if (hint && !ts.isTemplateLiteralTypeNode(child.parent?.parent ?? child)) notes.add(hint);
                const params = new Map(decl.typeParameters?.map((p, i) => [checker.getSymbolAtLocation(p.name), child.typeArguments[i]]));
                const expand = n => ts.isTypeReferenceNode(n) && params.has(checker.getSymbolAtLocation(n.typeName))
                  ? visit(params.get(checker.getSymbolAtLocation(n.typeName)))
                  : ts.visitEachChild(n, expand, context);
                return visit(params.size ? expand(decl.type) : decl.type);
              }
            }
          }
          return ts.visitEachChild(child, visit, context);
        };
        return visit;
      }]);
      const rendered = printer.printNode(ts.EmitHint.Unspecified, result.transformed[0], node.getSourceFile());
      result.dispose();
      return rendered.replace(/\n\s*/g, ' ');
    }
    const doc = s => {
      const body = text(s.getDocumentationComment(checker));
      // A file header can be attached to the first declaration by TypeScript.
      return /^[\w./-]+\.ts —/.test(body) ? undefined : body || undefined;
    };
    // The checker treats a scoped package as another tag and drops brace groups
    // in @param prose. Preserve the declaration's spelling, including @labpics/…
    const tags = s => {
      const items = [];
      for (const node of s.declarations ?? [s.declaration]) {
        for (const tag of ts.getJSDocTags(node)) {
          const raw = tag.getText().replace(/\r?\n[ \t]*\*[ \t]?/g, '\n').trim();
          if (items.length && /^@[^\s/]+\//.test(raw)) items[items.length - 1] += ` ${raw}`;
          else items.push(raw);
        }
      }
      return list(items);
    };
    const signature = sig => {
      const node = sig.getDeclaration();
      const params = node.parameters.map(p => print(p));
      const generic = node.typeParameters ? `<${node.typeParameters.map(print).join(', ')}>` : '';
      const construct = ts.isConstructorDeclaration(node);
      const returns = construct ? name : print(node.type);
      const specific = construct || target.declarations.length > 1;
      return { call: `${construct ? 'new ' : ''}${name}${generic}(${params.join(', ')}): ${returns}`,
        parameters: params, returns, description: specific ? doc(sig) : undefined, tags: specific ? tags(sig) : undefined };
    };
    const decl = target.declarations[0];
    const type = runtime ? checker.getTypeOfSymbol(target) : checker.getDeclaredTypeOfSymbol(target);
    const signatures = runtime ? [...type.getCallSignatures(), ...type.getConstructSignatures()]
      .filter(sig => sig.declaration && visible(sig.declaration)).map(signature) : [];
    const members = [];
    if (ts.isInterfaceDeclaration(decl) || ts.isClassDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) {
      for (const member of checker.getDeclaredTypeOfSymbol(target).getProperties()) {
        for (const field of member.declarations ?? []) {
          if (!visible(field) || ts.isParameter(field)) continue;
          const property = checker.getSymbolAtLocation(field.name) ?? member;
          members.push({ name: member.name, declaration: print(field), description: doc(property), tags: tags(property) });
        }
      }
    }
    const definition = ts.isTypeAliasDeclaration(decl) ? print(decl.type)
      : ts.isVariableDeclaration(decl) && !signatures.length ? print(decl.type ?? decl.initializer) : undefined;
    const annotations = tags(target);
    const stability = ['deprecated', 'experimental', 'stable'].find(tag => annotations?.some(t => t.split(' ')[0] === `@${tag}`));
    const typeParameters = list(decl.typeParameters?.map(print) ?? []);
    return { description: doc(target), tags: annotations, stability, signatures: list(signatures), definition,
      typeParameters, members: list(members), references: list([...references.values()]), notes: list([...notes]) };
  }

  return path => {
    const runtime = [], typeOnly = [], symbols = {};
    for (const symbol of exportsOf(path)) {
      const target = resolve(symbol);
      const value = (target.flags & ts.SymbolFlags.Value) && !checker.getTypeOnlyAliasDeclaration(symbol);
      (value ? runtime : typeOnly).push(symbol.name);
      symbols[symbol.name] = describe(target, symbol.name, value);
    }
    return { runtime: runtime.sort(), typeOnly: typeOnly.sort(), symbols };
  };
}

// Parse the same fenced examples and heading IDs as the site. No example is executed.
export async function readGuides(pkg) {
  const md = await createMarkdownRenderer(process.cwd(), { highlight: () => '' });
  const pages = {}, examples = [], tiers = {}, errors = {}, parameters = {}, migrations = [];
  try {
    for (const path of pkg.files.filter(file => file.startsWith('docs/'))) {
      const page = path.slice(5);
      const source = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
      const lines = source.split('\n');
      if (page === 'errors.md') {
        const catalog = parseErrorCatalog(source);
        deepStrictEqual(catalog.errors, []);
        for (const { code, line, status } of catalog.entries.values()) {
          const [, boundary, reason, fix] = lines[line - 1].split('|').slice(1).map(cell => cell.trim());
          errors[code] = { boundary, reason, fix, status };
        }
      }
      const tokens = md.parse(source, { relativePath: page });
      let title, href;
      for (const [index, token] of tokens.entries()) {
        if (token.type === 'heading_open') {
          title = tokens[index + 1].content;
          href = page + '#' + token.attrGet('id');
          if (token.tag === 'h1') pages[page] = title;
          if (page === 'api.md' && title === 'Параметры') {
            const next = tokens.slice(index + 1).find(t => t.type === 'heading_open');
            parameters.href = href;
            parameters.text = lines.slice(token.map[1], next?.map[0]).join('\n').trim();
          }
        }
        if (token.type === 'table_open') {
          const [header, , ...rows] = lines.slice(...token.map);
          for (const row of rows) {
            const [, left, right] = row.split('|').map(cell => cell.trim());
            if (page === 'compositor.md' && header.includes('`tier`')) {
              tiers[left.replaceAll('`', '')] = { contract: right, href };
            }
            if (page === 'migration.md' && header.includes('Раньше')) migrations.push({ from: left, to: right, href });
          }
        }
        if (token.type !== 'fence' || !token.content.includes(pkg.name)) continue;
        const language = token.info.split(/\s/)[0];
        if (!/^(?:typescript|javascript|[jt]sx?)$/.test(language)) continue;
        const file = `${path}.${token.map[0] + 1}.${({ typescript: 'ts', javascript: 'js' })[language] ?? language}`;
        const ast = ts.createSourceFile(file, token.content, ts.ScriptTarget.Latest);
        for (const node of ast.statements.filter(ts.isImportDeclaration)) {
          const spec = node.moduleSpecifier.text;
          if (spec !== pkg.name && !spec.startsWith(pkg.name + '/')) continue;
          const bindings = node.importClause?.namedBindings;
          const names = bindings && ts.isNamedImports(bindings) ? bindings.elements.map(e => (e.propertyName ?? e.name).text) : [];
          examples.push({ key: '.' + spec.slice(pkg.name.length), names, title, href, file, source: token.content });
        }
      }
    }
  } finally { await disposeMdItInstance(); }
  return { pages, examples, tiers, errors, parameters, migrations };
}

// Curate the first decisions, not a second list of signatures, URLs or weights.
function chooseTasks(entries) {
  return [
    ['.', 'animate', 'getting-started.md'], ['./native', 'animate', 'compiler.md'],
    ['./driver', 'MotionValue', 'recipes.md'], ['./compositor/follow', 'createCompositorFollow', 'compositor.md'],
    ['./compositor', 'springCSS', 'compositor.md'], ['./react', 'useSpringValue', 'react.md'],
  ].map(([key, name, page]) => {
    const { examples, symbols } = entries[key];
    const task = examples.find(e => e.href.startsWith(page + '#') && e.names.includes(name));
    if (!task || ['deprecated', 'experimental'].includes(symbols[name].stability)) throw new Error(`Check ${key} ${name} in ${page}`);
    return { key, name, title: task.title, href: task.href };
  });
}

const string = { type: 'string' };
const array = items => ({ type: 'array', items });
const record = additionalProperties => ({ type: 'object', additionalProperties });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const docs = { description: string, tags: array(string) };
const symbolSchema = object({ ...docs, stability: { enum: ['stable', 'experimental', 'deprecated'] }, definition: string,
  signatures: array(object({ call: string, parameters: array(string), returns: string, ...docs }, ['call', 'parameters', 'returns'])),
  members: array(object({ name: string, declaration: string, ...docs }, ['name', 'declaration'])),
  typeParameters: array(string), notes: array(string), guide: object({ href: string, text: string }),
  references: array(object({ key: string, name: string })),
}, []);
const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', ...object({
  format: { const: 1 }, name: string, version: string, tokens: record(true), springPresets: record(true),
  entries: record(object({ runtime: array(string), typeOnly: array(string), esmGzipBytes: { type: 'integer', minimum: 0 },
    symbols: record(symbolSchema), examples: array(object({ title: string, href: string, names: array(string) })) })),
  tasks: array(object({ key: string, name: string, title: string, href: string, importGzipBytes: { type: 'integer', minimum: 1 } })),
  migrations: array(object({ from: string, to: string, href: string })),
  pages: record(string), tiers: record(object({ contract: string, href: string })),
  errors: record(object({ boundary: string, reason: string, fix: string, status: { enum: ['active', 'retired', 'reserved'] } })),
}) };

function guides(api, description) {
  const index = [`# ${api.name} ${api.version}`, '', `> ${description}`, '',
    `- [Импорты, типы, вес и токены: ${Object.keys(api.entries).length} входов](api-manifest.json)`,
    '- [Сигнатуры и параметры](llms-full.txt)', '- [JSON Schema](api-manifest.schema.json)', '', '## Какой импорт выбрать', '',
    ...api.tasks.map(t => `- [${t.title}](${t.href}): ${t.name} из ${api.name + t.key.slice(1)} · ${t.importGzipBytes} Б gzip после сборки`),
    '', '## Импорты', ''];
  const full = [index[0], '', '## Compositor', ...Object.entries(api.tiers).map(([tier, { contract }]) => `${tier}: ${contract}`),
    '', '## Миграция', ...api.migrations.map(({ from, to }) => `${from} → ${to}`)];
  for (const [key, entry] of Object.entries(api.entries)) {
    const heading = `${api.name + key.slice(1)} · ${entry.esmGzipBytes} Б gzip`;
    const names = entry.runtime.map(name => name + (entry.symbols[name].stability ? ` (${entry.symbols[name].stability})` : ''));
    index.push(`- ${heading}: ${names.join(', ')}`);
    full.push('', `## ${heading}`, ...entry.examples.map(e => `[${e.title}](${e.href})`));
    for (const name of [...entry.runtime, ...entry.typeOnly]) {
      const s = entry.symbols[name];
      const generic = s.typeParameters ? `<${s.typeParameters.join(', ')}>` : '';
      full.push('', `${entry.typeOnly.includes(name) ? 'type ' : ''}${name}${generic}${s.definition ? ` = ${s.definition}` : ''}`);
      if (s.description) full.push(s.description);
      if (s.guide) full.push(s.guide.text);
      full.push(...s.tags ?? [], ...s.notes ?? []);
      for (const ref of s.references ?? []) {
        if (ref.key !== key) full.push(`${ref.name} → ${api.name + ref.key.slice(1)}`);
      }
      for (const sig of s.signatures ?? []) {
        full.push(sig.call);
        if (sig.description && sig.description !== s.description) full.push(sig.description);
        if (s.signatures.length > 1) full.push(...sig.tags ?? []);
      }
      for (const m of s.members ?? []) full.push(`  ${m.declaration}${m.description ? ` — ${m.description}` : ''}`, ...m.tags ?? []);
    }
  }
  index.push('', '## Документация', '', ...Object.entries(api.pages).map(([page, title]) => `- [${title}](${page})`));
  return { 'llms.txt': index.join('\n') + '\n', 'llms-full.txt': full.join('\n') + '\n' };
}

export async function emitApiManifest(outDir = 'dist') {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const { pages, examples, tiers, errors, parameters, migrations } = await readGuides(pkg);
  const exportsOf = declarations(pkg);
  const require = createRequire(import.meta.url);
  const entries = {};
  for (const [key, entry] of Object.entries(pkg.exports)) {
    const specifier = pkg.name + key.slice(1);
    const names = exportsOf(entry.import.types);
    deepStrictEqual(Object.keys(await import(specifier)).sort(), names.runtime, `${specifier}: ESM vs declarations`);
    deepStrictEqual(Object.keys(require(specifier)).sort(), names.runtime, `${specifier}: CJS vs declarations`);
    const { gzBytes } = measureEsmTransfer(entry.import.default, process.cwd());
    entries[key] = { ...names, esmGzipBytes: gzBytes, examples: [] };
  }
  for (const { key, title, href, names } of examples) {
    if (!entries[key] || names.some(name => !Object.hasOwn(entries[key].symbols, name))) throw new Error(`Unknown import in ${href}: ${key} ${names}`);
    const existing = entries[key].examples.find(e => e.href === href);
    if (existing) existing.names = [...new Set([...existing.names, ...names])];
    else entries[key].examples.push({ title, href, names });
  }
  // JSON drops callable helpers (including easing evaluators), retaining CSS and numeric tokens.
  const tokens = await import(`${pkg.name}/tokens`);
  const { springPresets } = await import(`${pkg.name}/spring`);
  if (!parameters.text) throw new Error('Missing parameter guide in docs/api.md');
  entries['.'].symbols.MotionOptions.guide = parameters;
  const tasks = await Promise.all(chooseTasks(entries).map(async task => {
    const { name, key } = task;
    const result = await measureScenario({ name, code: `export { ${name} } from '%DIST%';` },
      join(process.cwd(), pkg.exports[key].import.default));
    if (!result.totalGzBytes) throw new Error(`Cannot measure ${key} ${name}: ${result.error}`);
    return { ...task, importGzipBytes: result.totalGzBytes };
  }));
  const manifest = { format: 1, name: pkg.name, version: pkg.version, entries, tokens, springPresets, tasks, pages, tiers, errors, migrations };
  writeFileSync(join(outDir, 'api-manifest.json'), JSON.stringify(manifest) + '\n');
  writeFileSync(join(outDir, 'api-manifest.schema.json'), JSON.stringify(schema) + '\n');
  for (const [file, source] of Object.entries(guides(manifest, pkg.description))) writeFileSync(join(outDir, file), source);
}
