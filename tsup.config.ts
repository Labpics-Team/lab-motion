import { build, defineConfig } from 'tsup';
import { minify } from 'terser';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Несколько публичных субпутей используют один scheduler. Без приватного
 * self-reference `splitting: false` встраивает отдельный singleton в каждый
 * entry: совместный импорт animate + bindings запускал бы несколько rAF-циклов.
 * Точечный resolver сохраняет остальные entries самодостаточными и не плодит
 * общие чанки, но оставляет frame единым на уровне установленного пакета.
 */
const sharedFramePlugin = {
  name: 'shared-package-frame',
  setup(build: { onResolve: (options: { filter: RegExp }, callback: () => object) => void }) {
    build.onResolve({ filter: /^(?:\.\.\/)+frame\/index\.js$/ }, () => ({
      path: '#frame',
      external: true,
    }));
  },
};

/**
 * Node понимает package#imports, голый browser/CDN ESM — нет. После сборки
 * переводим только ESM-ссылки на физический общий entry; CJS сохраняет #frame
 * и выбирает .cjs через package.json. Относительный путь выводится из каждого
 * output-файла, поэтому вложенный compositor/stagger не является особым случаем.
 */
async function makeSharedFrameBrowserNative(): Promise<void> {
  const dist = resolve('dist');
  const frame = join(dist, 'frame', 'index.js');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    exports: { '.': { import: { default: string }; require: { default: string } } };
  };
  const root = pkg.exports['.'];
  const annotated = new Set([root.import.default, root.require.default].map(file => resolve(file)));
  if (!existsSync(frame)) throw new Error('build: отсутствует dist/frame/index.js');
  const pending = [dist];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(file);
        continue;
      }
      const esm = entry.name.endsWith('.js');
      if (!esm && !entry.name.endsWith('.cjs')) continue;
      const source = readFileSync(file, 'utf8');
      let rewritten = source;
      if (esm && rewritten.includes('#frame')) {
        let specifier = relative(dirname(file), frame).replaceAll('\\', '/');
        if (!specifier.startsWith('.')) specifier = './' + specifier;
        rewritten = rewritten.replace(/(["'])#frame\1/g, JSON.stringify(specifier));
        if (rewritten.includes('#frame')) {
          throw new Error(`build: не переписан browser-import #frame в ${file}`);
        }
      }
      if (!annotated.has(file) && /[@#]__[A-Z_]+__/.test(rewritten)) {
        // Legacy entries сохраняют прежнюю политику вывода; root оставляет
        // PURE для downstream tree-shaking. Удаляем только metadata через AST:
        // строки и шаблоны могут сами содержать текст, похожий на комментарий.
        const rendered = await minify(rewritten, {
          compress: false, mangle: false, module: esm,
          format: { preserve_annotations: false },
        });
        if (rendered.code === undefined) throw new Error(`build: нет JavaScript для ${file}`);
        rewritten = rendered.code;
      }
      if (rewritten !== source) writeFileSync(file, rewritten);
    }
  }
}

/**
 * Entry-points НЕ дублируются руками: package.json `exports` — единственный
 * источник (раньше список жил и здесь, и в exports, а дрейф ловил только
 * поздний pack-smoke). Для каждого субпутя берётся ESM-цель `import.default`
 * вида ./dist/<name>.js и превращается в пару <name> → src/<name>.ts
 * (корневой '.' даёт index → src/index.ts). Ключ-строка на ресурс вне dist
 * (не-JS ключ) — легальный passthrough, не entry; всё остальное без валидной
 * dist-JS-цели или без исходника — ошибка ДО сборки.
 */
export function entriesFromPackageExports(): Record<string, string> {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    exports?: Record<string, unknown>;
    imports?: Record<string, unknown>;
  };
  const exportsMap = pkg.exports ?? {};
  if (Object.keys(exportsMap).length === 0) {
    throw new Error('build: package.json не содержит exports — нечего собирать');
  }
  const entries: Record<string, string> = {};
  for (const [subpath, target] of Object.entries(exportsMap)) {
    if (typeof target === 'string' && !target.startsWith('./dist/')) continue;
    const esm = typeof target === 'string'
      ? target
      : (target as { import?: { default?: unknown } } | null)?.import?.default;
    const match = typeof esm === 'string' ? /^\.\/dist\/(.+)\.js$/.exec(esm) : null;
    if (match === null) {
      throw new Error(`build: exports['${subpath}'] не указывает import.default на ./dist/*.js`);
    }
    const name = match[1]!;
    const source = `src/${name}.ts`;
    if (!existsSync(source)) {
      throw new Error(`build: exports['${subpath}'] требует отсутствующий исходник ${source}`);
    }
    if (entries[name] !== undefined) {
      throw new Error(`build: exports дублируют dist-цель ${name} (субпуть '${subpath}')`);
    }
    entries[name] = source;
  }
  // Частные точки нужны внутренним регрессионным потребителям; наружу они не экспортируются.
  for (const [key, target] of Object.entries(pkg.imports ?? {})) {
    const esm = typeof target === 'string' ? target : (target as { import?: unknown } | null)?.import;
    const match = typeof esm === 'string' ? /^\.\/dist\/(.+)\.js$/.exec(esm) : null;
    if (!match) throw new Error(`build: imports['${key}'] требует dist-JS`);
    const name = match[1]!;
    if (entries[name] !== undefined) continue;
    const source = `src/${name}.ts`;
    if (!existsSync(source)) throw new Error(`build: imports['${key}'] требует ${source}`);
    entries[name] = source;
  }
  return entries;
}

// Декларации НЕ собираются tsup: DTS-бандлинг держал полный чекер в воркере
// и упирался в heap (двухфазная сборка была временным ответом). Теперь их
// эмитит scripts/emit-declarations.mjs по-файлово через ts.transpileDeclaration
// под контрактом isolatedDeclarations — память O(файла), воркеров нет.
// Панель и числовой драйвер используют один и тот же MotionValue. Между
// этими входами разделяем и физику, и код подписок. Остальные входы остаются
// самостоятельными, чтобы одиночный импорт не загружал чужие модули.
const entries = entriesFromPackageExports();
const interactive: Record<string, string> = {};
for (const name of ['driver/index', 'compositor/follow/index']) {
  interactive[name] = entries[name]!;
  delete entries[name];
}

export default defineConfig({
  entry: entries,
  format: ['cjs', 'esm'],
  dts: false,
  splitting: false,
  // Карты не входят в npm-артефакт; их генерация оставляла в runtime-файлах
  // ссылки на отсутствующие ресурсы и создавала ложные 404 в DevTools.
  sourcemap: false,
  clean: true,
  minify: 'terser',
  // tsup запускает ESM/CJS minify параллельно, а Terser дописывает служебные
  // поля в nested options. Свежие объекты не дают форматам менять друг друга.
  terserOptions: {
    get compress() { return { passes: 3, pure_getters: true }; },
    get mangle() { return { properties: { regex: /^_/ } }; },
    // Чистые фабрики должны оставаться видимыми сборщику потребителя после публикации dist.
    get format() { return { preserve_annotations: true }; },
  },
  treeshake: true,
  esbuildPlugins: [sharedFramePlugin],
  async onSuccess() {
    await build({
      entry: interactive, config: false, format: ['esm', 'cjs'],
      splitting: true, clean: false, treeshake: true, sourcemap: false,
      minify: false, esbuildPlugins: [sharedFramePlugin],
    });
    // Terser назначает имена полям по порядку обхода. У параллельных
    // чанков этого порядка нет. Делим словарь в пределах одного формата.
    const cache = { esm: {}, cjs: {} };
    const parts = [
      ...readdirSync('dist').filter(name => /^chunk-.+\.c?js$/.test(name)),
      ...Object.keys(interactive).flatMap(name => [name + '.js', name + '.cjs']),
    ];
    for (const name of parts.sort()) {
      const file = join('dist', name);
      const esm = name.endsWith('.js');
      const { code } = await minify(readFileSync(file, 'utf8'), {
        module: esm, toplevel: true, nameCache: esm ? cache.esm : cache.cjs,
        compress: { passes: 3, pure_getters: true, reduce_funcs: false },
        mangle: { properties: { regex: /^_/ } },
      });
      if (!code) throw new Error('Empty output: ' + file);
      writeFileSync(file, code);
    }
    await makeSharedFrameBrowserNative();
  },
});
