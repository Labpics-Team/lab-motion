/**
 * pnpm size проверяет вес опубликованных ESM-файлов и кода приложения после
 * сборки. Каждый файл CDN сжимается отдельно. У приложения считаем первый
 * запрос и весь граф, включая отложенные импорты.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, dirname, isAbsolute, relative, sep as pathSeparator } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build, buildSync } from 'esbuild';
import {
  canonicalGzip,
  observationalBrotli,
} from './compression-oracle.mjs';

export const CORE_GATE_BYTES = 2220;
export const SUBPATH_GATE_BYTES = 4608;
export const FULL_ANIMATE_GATE_BYTES = 15_600;
// Браузер без сборщика загружает весь корневой API, включая reveal и snap.
const ROOT_API_GATE_BYTES = 18 * 1024;
export const FULL_CORE_CONSUMER_GATE_BYTES = 2330;
export const NATIVE_GATE_BYTES = 1024;
export const IN_VIEW_GATE_BYTES = 1839;
export const IN_VIEW_CONSUMER_GATE_BYTES = 1908;
export const COMPOSITOR_CAPABILITY_GATE_BYTES = 6600;
export const COMPOSITOR_FOLLOW_GATE_BYTES = 6450 + 1024;
export const ANIMATE_COMPOSITOR_MIXED_GATE_BYTES = 17_500;

export const BESPOKE_SUBPATH_GATES = {
  './behaviors/reorder': 1518,
  './utils': 1400,
  './compiler/vite': 9163,
  './compiler/runtime': 341,
  './compositor': 6450,
  './compositor/stagger': 6450,
  './compositor/follow': COMPOSITOR_FOLLOW_GATE_BYTES,
  './tokens': 1650,
  './projection': 5750,
  './smart': 7450,
  './presets': 5600,
  './animate': FULL_ANIMATE_GATE_BYTES,
  './native': NATIVE_GATE_BYTES,
  './compiler/surface': 1024,
  './in-view': IN_VIEW_GATE_BYTES,
  './behaviors': 4600,
};

export const IMPORT_COST_SCENARIOS = [
  { name: 'root reveal', gate: 1000, code: `import { reveal } from '%DIST%/../motion/index.js'; reveal('.card', { stagger: 35 });` },
  { name: 'root bindPointer', gate: 1024, code: `import { bindPointer } from '%DIST%/../motion/index.js'; bindPointer(handle, drag);` },
  { name: 'root snap', gate: 3072, code: `import { snap } from '%DIST%/../motion/index.js'; snap(handle, [[panel, { y: [320, 0] }]]);` },
  {
    name: 'root playback',
    gate: 16_000,
    code: `export { animate, sequence, scope, layout, value, MotionError, playhead } from '%DIST%/../motion/index.js';`,
  },
  { name: 'root animate', gate: 12_550, code: `import { animate } from '%DIST%/../motion/index.js'; export { animate };` },
  { name: 'root component scope', gate: 15_550, code: `import { scope } from '%DIST%/../motion/index.js'; export { scope };` },
  { name: 'root layout', gate: 7600, code: `import { layout } from '%DIST%/../motion/index.js'; export { layout };` },
  { name: 'root playhead', gate: 1750, code: `import { playhead } from '%DIST%/../motion/index.js'; export { playhead };` },
  { name: 'root MotionError', gate: 200, code: `import { MotionError } from '%DIST%/../motion/index.js'; export { MotionError };` },
  {
    name: 'reorder-controlled',
    code: `import {createReorder} from '%DIST%/../behaviors/reorder/index.js'; console.log(createReorder({items:[],onReorder:console.log}));`,
    gate: 1522,
  },
  {
    name: 'native spring-to',
    code: `import { animate } from '%DIST%/../native/index.js'; console.log(animate('.hero', { translate: '240px', opacity: 1 }).length);`,
    gate: NATIVE_GATE_BYTES,
  },
  {
    name: 'surface executor',
    code: `import { runSurface } from '%DIST%/../compiler/surface/index.js'; console.log(typeof runSurface);`,
    gate: 1024,
  },
  {
    name: 'in-view one-liner',
    code: `import { inView } from '%DIST%/../in-view/index.js'; console.log(typeof inView('.card', () => () => {}));`,
    gate: IN_VIEW_CONSUMER_GATE_BYTES,
  },
  {
    name: 'only-spring',
    code: `import { spring } from '%DIST%'; console.log(spring({mass:1,stiffness:200,damping:20}, 0.1).value);`,
    gate: 920,
  },
  {
    name: 'projection-core-only',
    code: `import { projectAt } from '%DIST%/../projection/index.js'; console.log(projectAt({first:{x:0,y:0,width:1,height:1},last:{x:0,y:0,width:1,height:1}}, null, 0.5).sx);`,
    gate: 720,
  },
  {
    name: 'projection-dom-one-liner',
    code: `import { createDomProjection } from '%DIST%/../projection/index.js'; const p = createDomProjection(); p.capture([]); p.play(); p.cancel(); console.log(p.playing);`,
    gate: 5750,
  },
  {
    name: 'only-MotionValue',
    code: `import { MotionValue } from '%DIST%'; const m = new MotionValue({initial:0, spring:{mass:1,stiffness:200,damping:20}}); m.onChange(v=>console.log(v)); m.setTarget(1);`,
    gate: 1660,
  },
  {
    name: 'public driver MotionValue',
    code: `import { MotionValue } from '%DIST%/../driver/index.js'; const v = new MotionValue({initial:0, spring:{response:320,bounce:.2}}); v.onChange(console.log); v.setTarget(1,performance.now()); console.log(v.finished);`,
    gate: 2100,
  },
  {
    name: 'full-core',
    code: `import * as M from '%DIST%'; console.log(Object.keys(M).length, M.spring({mass:1,stiffness:200,damping:20},0.1).value);`,
    gate: FULL_CORE_CONSUMER_GATE_BYTES,
  },
  {
    name: 'compositor-stagger capability',
    code: `import { CompositorSpring, CompositorStaggerGroup, compileSpringPlan, compileStaggerPlan } from '%DIST%/../compositor/stagger/index.js'; console.log(CompositorSpring, CompositorStaggerGroup, compileSpringPlan, compileStaggerPlan);`,
    gate: COMPOSITOR_CAPABILITY_GATE_BYTES,
  },
  {
    name: 'compositor-follow capability',
    code: `import { createCompositorFollow, compileSpringPlan } from '%DIST%/../compositor/follow/index.js'; console.log(createCompositorFollow, compileSpringPlan);`,
    gate: COMPOSITOR_FOLLOW_GATE_BYTES,
  },
  {
    name: 'animate + compositor',
    code: `import { animate } from '%DIST%/../animate/index.js'; import { compileSpringLinear } from '%DIST%/../compositor/index.js'; console.log(typeof animate('.hero', { x: 240, opacity: 1 }).pause, typeof compileSpringLinear);`,
    gate: ANIMATE_COMPOSITOR_MIXED_GATE_BYTES,
  },
  {
    name: 'only-clamp (utils tree-shake)',
    code: `import { clamp } from '%DIST%/../utils/index.js'; console.log(clamp(0,1,2));`,
    gate: 340,
  },
  {
    name: 'animate-one-liner (фасад)',
    code: `import { animate } from '%DIST%/../animate/index.js'; console.log(typeof animate('.hero', { x: 240, opacity: 1 }).pause);`,
    gate: FULL_ANIMATE_GATE_BYTES,
  },
  {
    name: 'animate component scope',
    code: `import { createAnimateScope } from '%DIST%/../animate/index.js'; const s=createAnimateScope(document.querySelector('.panel')); s.animate('.item', { x:240, opacity:1 }); document.querySelector('.close').addEventListener('click',s.destroy);`,
    gate: 15_700,
  },
  {
    name: 'state-cascade',
    code: `import { createStateCascade } from '%DIST%/../behaviors/index.js'; const state = createStateCascade(); const layer = state.createLayer({ x: 0 }); layer.set({ x: 1 }); console.log(state.snapshot()); state.destroy();`,
    gate: 1024,
  },
];

const SCENARIO_OUTDIR = '.size-gate-scenario';
const SCENARIO_ENTRY_SOURCE = '__lab_motion_size_scenario__.mjs';

// Заморожено по Metafile.outputs.imports из pinned esbuild 0.28.1. Новый kind
// требует явного решения о static/dynamic семантике, иначе гейт падает закрыто.
const ESBUILD_OUTPUT_IMPORT_KINDS = new Set([
  'entry-point',
  'import-statement',
  'require-call',
  'dynamic-import',
  'require-resolve',
  'import-rule',
  'composes-from',
  'url-token',
  'file-loader',
]);

/**
 * Разбирает output-граф esbuild без зависимости от порядка outputFiles.
 * Initial — только статическое замыкание сценарного entry; lazy — всё, что
 * достижимо после первого dynamic-import. Set-ы делают общий chunk одним
 * физическим transfer, даже если на него ссылаются несколько lazy entry.
 */
export function measureScenarioOutputGraph(result, { absWorkingDir, outdir, entryPoint }) {
  const outputs = result?.metafile?.outputs;
  if (!outputs || typeof outputs !== 'object') {
    throw new Error('scenario metafile.outputs отсутствует');
  }
  if (!Array.isArray(result.outputFiles) || result.outputFiles.length === 0) {
    throw new Error('scenario outputFiles отсутствует или пуст');
  }

  // outputFiles у esbuild физикализует symlink-префиксы (например /var →
  // /private/var). Канонический ID относительно realpath(outdir) одинаков для
  // metafile, outputFiles, macOS symlink-префиксов и Windows-разделителей.
  const workingDir = realpathSync(absWorkingDir);
  const outputRoot = resolve(workingDir, outdir);
  const expectedEntryPoint = isAbsolute(entryPoint)
    ? resolve(entryPoint)
    : resolve(workingDir, entryPoint);
  const outputId = (name, description) => {
    if (typeof name !== 'string') throw new Error(`${description} не содержит path`);
    const fromRoot = relative(outputRoot, resolve(workingDir, name));
    if (
      fromRoot === '..' ||
      fromRoot.startsWith(`..${pathSeparator}`) ||
      isAbsolute(fromRoot)
    ) throw new Error(`${description} вышел за границу scenario outdir: ${name}`);
    return fromRoot.split(pathSeparator).join('/');
  };

  const nodes = new Map();
  for (const [name, metadata] of Object.entries(outputs)) {
    const id = outputId(name, `scenario metafile output ${name}`);
    if (nodes.has(id)) {
      throw new Error(`scenario metafile содержит неоднозначный output: ${name}`);
    }
    nodes.set(id, metadata);
  }
  if (nodes.size === 0) throw new Error('scenario metafile.outputs пуст');

  const files = new Map();
  for (const file of result.outputFiles) {
    if (!(file?.contents instanceof Uint8Array)) {
      throw new Error('scenario outputFile не содержит path/contents');
    }
    const id = outputId(file.path, `scenario outputFile ${file.path}`);
    if (files.has(id)) {
      throw new Error(`scenario outputFiles содержит дубликат: ${file.path}`);
    }
    files.set(id, file.contents);
  }

  const withoutFile = [...nodes.keys()].find((id) => !files.has(id));
  if (withoutFile) throw new Error(`scenario output отсутствует в outputFiles: ${withoutFile}`);
  const withoutNode = [...files.keys()].find((id) => !nodes.has(id));
  if (withoutNode) throw new Error(`scenario output отсутствует в metafile: ${withoutNode}`);

  const entryPointMatches = (value) => {
    if (typeof value !== 'string') return false;
    if (isAbsolute(value)) return resolve(value) === expectedEntryPoint;
    return resolve(workingDir, value) === expectedEntryPoint;
  };
  const entryCandidates = [...nodes.entries()]
    .filter(([, metadata]) => entryPointMatches(metadata.entryPoint));
  if (entryCandidates.length === 0) {
    throw new Error(`scenario entryPoint не найден в metafile: ${entryPoint}`);
  }
  if (entryCandidates.length > 1) {
    throw new Error(`scenario entryPoint неоднозначен в metafile: ${entryPoint}`);
  }
  const entryId = entryCandidates[0][0];

  const targetId = (path, description) => {
    const id = outputId(path, description);
    if (!nodes.has(id)) throw new Error(`${description} указывает на отсутствующий output`);
    return id;
  };
  const edgesOf = (id) => {
    const node = nodes.get(id);
    if (!Array.isArray(node?.imports)) throw new Error(`scenario imports отсутствует: ${id}`);
    const edges = [];
    for (const edge of node.imports) {
      if (!edge || typeof edge !== 'object' || typeof edge.path !== 'string') {
        throw new Error(`scenario import edge повреждён: ${id}`);
      }
      if (edge.external !== undefined && typeof edge.external !== 'boolean') {
        throw new Error(`scenario import external должен быть boolean: ${id}`);
      }
      if (typeof edge.kind !== 'string' || !ESBUILD_OUTPUT_IMPORT_KINDS.has(edge.kind)) {
        throw new Error(`scenario import kind неизвестен: ${String(edge.kind)}`);
      }
      if (edge.external === true) continue;
      edges.push({
        target: targetId(edge.path, `scenario import ${edge.path}`),
        dynamic: edge.kind === 'dynamic-import',
      });
    }
    if (node.cssBundle !== undefined) {
      if (typeof node.cssBundle !== 'string') {
        throw new Error(`scenario cssBundle повреждён: ${id}`);
      }
      edges.push({
        target: targetId(node.cssBundle, `scenario cssBundle ${node.cssBundle}`),
        dynamic: false,
      });
    }
    return edges;
  };

  const collect = (seeds, found, excluded, deferDynamic) => {
    const deferred = [];
    const pending = [...seeds];
    while (pending.length > 0) {
      const id = pending.pop();
      if (excluded?.has(id) || found.has(id)) continue;
      found.add(id);
      for (const edge of edgesOf(id)) {
        if (deferDynamic && edge.dynamic) deferred.push(edge.target);
        else pending.push(edge.target);
      }
    }
    return deferred;
  };
  const initial = new Set();
  const lazySeeds = collect([entryId], initial, null, true);
  const lazy = new Set();
  collect(lazySeeds, lazy, initial, false);

  if (initial.size + lazy.size !== nodes.size) {
    const unreachable = [...nodes.keys()]
      .filter((id) => !initial.has(id) && !lazy.has(id));
    throw new Error(`scenario graph содержит недостижимые outputs: ${unreachable.join(', ')}`);
  }

  const aggregate = (paths) => {
    let rawBytes = 0;
    let gzBytes = 0;
    let brBytes = 0;
    for (const id of paths) {
      const contents = files.get(id);
      rawBytes += contents.length;
      gzBytes += canonicalGzip(contents).length;
      brBytes += observationalBrotli(contents).length;
    }
    return { rawBytes, gzBytes, brBytes, files: paths.size };
  };
  const initialSize = aggregate(initial);
  const lazySize = aggregate(lazy);

  return {
    // Старые aliases означают initial: действующие пороги не меняют смысл.
    rawBytes: initialSize.rawBytes,
    gzBytes: initialSize.gzBytes,
    brBytes: initialSize.brBytes,
    initialFiles: initialSize.files,
    lazyRawBytes: lazySize.rawBytes,
    lazyGzBytes: lazySize.gzBytes,
    lazyBrBytes: lazySize.brBytes,
    lazyFiles: lazySize.files,
    totalRawBytes: initialSize.rawBytes + lazySize.rawBytes,
    totalGzBytes: initialSize.gzBytes + lazySize.gzBytes,
    totalBrBytes: initialSize.brBytes + lazySize.brBytes,
    totalFiles: initialSize.files + lazySize.files,
  };
}

export function evaluateScenarioBudget(measurement) {
  const { gzBytes, gate, totalGzBytes, totalGate } = measurement ?? {};
  if (
    ![gzBytes, gate, totalGzBytes, totalGate].every(Number.isFinite) ||
    gzBytes < 0 || totalGzBytes < gzBytes || gate <= 0 || totalGate <= 0
  ) {
    throw new Error('scenario budget measurement неполон или некорректен');
  }
  const initialExceeded = gzBytes > gate;
  const totalExceeded = totalGzBytes > totalGate;
  return {
    initialExceeded,
    totalExceeded,
    exceeded: initialExceeded || totalExceeded,
  };
}

/**
 * Меряет один сценарий: esbuild stdin (без временных файлов) → split+minify ESM
 * → initial/lazy/total. Ошибка сборки или неполный output-граф НЕ маскируется —
 * возвращается error, гейт падает громко.
 */
export async function measureScenario(scenario, distIndexPath) {
  // Прямые слэши: esbuild принимает абсолютный путь как спецификатор,
  // но не file://-URL; бэкслэши Windows ломают парсинг строки-импорта.
  const code = scenario.code.replaceAll('%DIST%', distIndexPath.replace(/\\/g, '/'));
  const totalGate = scenario.totalGate ?? scenario.gate;
  try {
    const absWorkingDir = realpathSync(dirname(distIndexPath));
    const entryPoint = resolve(absWorkingDir, SCENARIO_ENTRY_SOURCE);
    const result = await build({
      absWorkingDir,
      stdin: {
        contents: code,
        resolveDir: absWorkingDir,
        loader: 'js',
        sourcefile: entryPoint,
      },
      bundle: true,
      minify: true,
      format: 'esm',
      splitting: true,
      metafile: true,
      outdir: SCENARIO_OUTDIR,
      write: false,
      logLevel: 'silent',
    });
    return {
      name: scenario.name,
      ...measureScenarioOutputGraph(result, {
        absWorkingDir,
        outdir: SCENARIO_OUTDIR,
        entryPoint,
      }),
      gate: scenario.gate,
      totalGate,
    };
  } catch (err) {
    return {
      name: scenario.name,
      error: String(err?.message ?? err).split('\n')[0],
      gate: scenario.gate,
      totalGate,
    };
  }
}

/**
 * Рекурсивно достаёт СТРОКОВЫЙ путь из conditional-exports значения.
 * package.json "exports" допускает произвольную вложенность условий
 * (например `{ import: { types, default } }`), поэтому просто `value.import`
 * не гарантированно строка — нужно спускаться, пока не найдётся строка.
 * Возвращает null, если строкового пути нет (вместо падения с TypeError).
 */
function resolveImportString(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const nested = value.import ?? value.default;
    if (nested !== undefined) return resolveImportString(nested);
  }
  return null;
}

/**
 * Выводит список { key, label, importPath, gate } из package.json → exports.
 * Работает с любой формой exports-значения: строка, conditional-объект с
 * полем "import"/"default", включая произвольно вложенные условия. Чистая
 * функция — без чтения диска и без побочных эффектов, что делает её
 * напрямую юнит-тестируемой без сборки dist/.
 */
export function deriveKernelEntry(pkg) {
  if (!Object.hasOwn(pkg.imports ?? {}, '#kernel')) return undefined;
  const target = resolveImportString(pkg.imports['#kernel']);
  if (!target) throw new Error('package.json: imports["#kernel"] не содержит ESM-цель');
  return { key: '#kernel', label: 'core (#kernel)', importPath: target.replace(/^\.\//, ''), gate: CORE_GATE_BYTES };
}

export function deriveEntriesFromExports(pkg) {
  const exportsField = pkg.exports;
  if (!exportsField || typeof exportsField !== 'object') {
    throw new Error('package.json: поле "exports" отсутствует или не объект — размерный гейт не может вывести subpath-точки');
  }

  return Object.entries(exportsField)
    .map(([key, value]) => {
      const importPath = resolveImportString(value);
      if (!importPath) return null;
      const facade = key === '.' && importPath === './dist/motion/index.js';
      const label = facade ? 'motion API' : key === '.' ? 'core (index)' : key.replace(/^\.\//, '');
      return {
        key,
        label,
        importPath: importPath.replace(/^\.\//, ''),
        gate:
          key === '.'
            ? facade ? ROOT_API_GATE_BYTES : CORE_GATE_BYTES
            : (BESPOKE_SUBPATH_GATES[key] ?? SUBPATH_GATE_BYTES),
      };
    })
    .filter(Boolean);
}

/**
 * Измеряет gz-вес каждой entry относительно ROOT. Чистая функция ввода/вывода
 * данных (без console.log) — тестируема отдельно от CLI-форматирования.
 */
/**
 * Начальная CDN-передача ESM — entry плюс рекурсивное замыкание СТАТИЧЕСКИХ
 * относительных импортов. Каждый файл сжимается отдельно, как отдельный HTTP-
 * ответ; dynamic import не входит до фактического вызова, bare peer imports
 * принадлежат приложению, а не этому npm-пакету.
 */
export function measureEsmTransfer(importPath, root) {
  const normalizedEntry = importPath.replaceAll('\\', '/');
  const entryAbsolute = resolve(root, normalizedEntry);
  if (!existsSync(entryAbsolute)) {
    const error = new Error(`ESM entry отсутствует: ${importPath}`);
    error.code = 'ENOENT';
    throw error;
  }
  const distRoot = realpathSync(resolve(root, 'dist'));
  const assertInsideDist = (name) => {
    const absolute = resolve(root, name);
    const physical = realpathSync(absolute);
    const fromDist = relative(distRoot, physical);
    if (fromDist.startsWith(`..${pathSeparator}`) || fromDist === '..' || isAbsolute(fromDist)) {
      throw new Error(`ESM shipped graph вышел за границу dist: ${name}`);
    }
  };
  assertInsideDist(normalizedEntry);
  const graph = buildSync({
    absWorkingDir: root,
    entryPoints: [normalizedEntry],
    bundle: true,
    treeShaking: false,
    packages: 'external',
    format: 'esm',
    platform: 'browser',
    write: false,
    outdir: '.size-gate-meta',
    metafile: true,
    logLevel: 'silent',
  }).metafile;
  const inputNames = Object.keys(graph.inputs);
  const entryName = inputNames.find((name) => resolve(root, name) === entryAbsolute);
  if (entryName === undefined) throw new Error(`ESM entry не найден в графе: ${importPath}`);

  const closure = new Set();
  const pending = [entryName];
  while (pending.length > 0) {
    const name = pending.pop();
    if (closure.has(name)) continue;
    assertInsideDist(name);
    closure.add(name);
    const input = graph.inputs[name];
    if (input === undefined) throw new Error(`ESM input отсутствует в metafile: ${name}`);
    for (const edge of input.imports) {
      if (
        !edge.external &&
        (edge.kind === 'import-statement' || edge.kind === 'import-rule')
      ) pending.push(edge.path);
    }
  }

  let rawBytes = 0;
  let gzBytes = 0;
  let brBytes = 0;
  let entryRawBytes = 0;
  let entryGzBytes = 0;
  let entryBrBytes = 0;
  for (const name of closure) {
    const raw = readFileSync(resolve(root, name));
    const gz = canonicalGzip(raw).length;
    const br = observationalBrotli(raw).length;
    rawBytes += raw.length;
    gzBytes += gz;
    brBytes += br;
    if (name === entryName) {
      entryRawBytes = raw.length;
      entryGzBytes = gz;
      entryBrBytes = br;
    }
  }
  return {
    rawBytes,
    gzBytes,
    brBytes,
    entryRawBytes,
    entryGzBytes,
    entryBrBytes,
    closureFiles: closure.size,
  };
}

export function measureEntries(entries, root) {
  let totalGzBytes = 0;
  let totalBrBytes = 0;
  let hasWarnings = false;

  const rows = entries.map(entry => {
    let measured;
    try {
      measured = measureEsmTransfer(entry.importPath, root);
    } catch (err) {
      hasWarnings = true;
      // Различаем "файла нет" (ожидаемо до сборки/для ещё-не-смерженных
      // subpath) от прочих ошибок (EACCES и т.п.), которые маскировать
      // нельзя — это реальный сбой окружения, не отсутствующий dist/.
      const reason = err?.code === 'ENOENT' ? 'MISSING' : `ERROR(${err?.code ?? err?.message ?? 'unknown'})`;
      return { label: entry.label, error: `${reason}: ${entry.importPath}` };
    }

    totalGzBytes += measured.gzBytes;
    totalBrBytes += measured.brBytes;
    const exceeded = entry.gate !== null && measured.gzBytes > entry.gate;
    if (exceeded) hasWarnings = true;

    return {
      label: entry.label,
      ...measured,
      gate: entry.gate,
      exceeded,
    };
  });

  return { rows, totalGzBytes, totalBrBytes, hasWarnings };
}

async function runCli() {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const ROOT = resolve(__dirname, '..');

  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
  const entries = deriveEntriesFromExports(pkg);
  const kernel = deriveKernelEntry(pkg);
  if (kernel) entries.push(kernel);
  const { rows, totalGzBytes, totalBrBytes, hasWarnings: measuredWarnings } = measureEntries(entries, ROOT);
  let hasWarnings = measuredWarnings;

  const annotateError = (message) => {
    if (process.env.GITHUB_ACTIONS !== 'true') return;
    const escaped = String(message).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    console.log(`::error title=Bundle size::${escaped}`);
  };

  // ─── вывод ────────────────────────────────────────────────────────────────

  const COL = { label: 22, files: 7, raw: 10, gz: 10, br: 10 };

  const pad = (s, n) => String(s).padEnd(n);
  const lpad = (s, n) => String(s).padStart(n);

  console.log('\n@labpics/motion — bundle size (ESM, канонический gzip-9 + Brotli-11)\n');
  console.log(
    pad('Entry', COL.label) +
    lpad('Files', COL.files) +
    lpad('Raw', COL.raw) +
    lpad('GZ', COL.gz) +
    lpad('BR', COL.br) +
    '  Status'
  );
  console.log('-'.repeat(COL.label + COL.files + COL.raw + COL.gz + COL.br + 10));

  for (const row of rows) {
    if (row.error) {
      console.log(pad(row.label, COL.label) + '  ' + row.error);
      annotateError(`entry ${row.label}: ${row.error}`);
      continue;
    }

    const filesFmt = lpad(row.closureFiles, COL.files);
    const rawFmt = lpad((row.rawBytes / 1024).toFixed(2) + ' KB', COL.raw);
    const gzFmt = lpad((row.gzBytes / 1024).toFixed(2) + ' KB gz', COL.gz + 3);
    const brFmt = lpad((row.brBytes / 1024).toFixed(2) + ' KB br', COL.br + 3);

    let status = 'OK';
    if (row.exceeded) {
      status = `WARN > ${(row.gate / 1024).toFixed(1)} KB gz [OPEN ITEM]`;
      annotateError(`entry ${row.label}: gzip ${row.gzBytes} B > budget ${row.gate} B; excess ${row.gzBytes - row.gate} B`);
    }

    console.log(pad(row.label, COL.label) + filesFmt + rawFmt + gzFmt + brFmt + '  ' + status);
  }

  console.log('-'.repeat(COL.label + COL.files + COL.raw + COL.gz + COL.br + 10));
  const totalFmt = (totalGzBytes / 1024).toFixed(2);
  const totalBrFmt = (totalBrBytes / 1024).toFixed(2);
  console.log(
    pad(`SUM COSTS (${rows.length}; shared повторён)`, COL.label + COL.files + COL.raw) +
      lpad(totalFmt + ' KB gz', COL.gz + 3) +
      lpad(totalBrFmt + ' KB br', COL.br + 3),
  );

  // ─── OPEN ITEMS ─────────────────────────────────────────────────────────

  if (hasWarnings) {
    const core = rows.find(r => r.label === 'core (#kernel)') ?? rows.find(r => r.label === 'core (index)');
    if (core && !core.error && core.exceeded) {
      console.log(`
РЕГРЕССИЯ РАЗМЕРА
-----------------
${core.label} gz = ${(core.gzBytes / 1024).toFixed(2)} KB > порог ${(core.gate / 1024).toFixed(2)} KB.
  Ядро выросло относительно зафиксированного после s09 веса (~2.04 KB gz).
  Найди раздувший коммит/правку и убери причину — порог не поднимать
  без явного решения Даниила (это и есть класс, который гейт ловит).
`);
    }
  }

  // ─── сценарный import-cost (главный потребительский гейт) ───────────────

  console.log('\nimport-cost потребителя (esbuild bundle+minify+gzip/Brotli против dist)\n');
  const distIndexPath = resolve(ROOT, 'dist/index.js');
  for (const scenario of IMPORT_COST_SCENARIOS) {
    const m = await measureScenario(scenario, distIndexPath);
    if (m.error) {
      hasWarnings = true;
      console.log(pad(m.name, COL.label) + `  FAIL: ${m.error}`);
      annotateError(`import ${m.name}: ${m.error}`);
      continue;
    }
    const budget = evaluateScenarioBudget(m);
    if (budget.exceeded) hasWarnings = true;
    if (budget.initialExceeded) {
      annotateError(`import ${m.name}: initial gzip ${m.gzBytes} B > budget ${m.gate} B; excess ${m.gzBytes - m.gate} B`);
    }
    if (budget.totalExceeded && (m.totalGzBytes !== m.gzBytes || m.totalGate !== m.gate)) {
      annotateError(`import ${m.name}: total gzip ${m.totalGzBytes} B > budget ${m.totalGate} B; excess ${m.totalGzBytes - m.totalGate} B`);
    }
    const failures = [];
    if (budget.initialExceeded) failures.push(`initial ${m.gzBytes} B > ${m.gate} B`);
    if (
      budget.totalExceeded &&
      (m.totalGzBytes !== m.gzBytes || m.totalGate !== m.gate)
    ) failures.push(`total ${m.totalGzBytes} B > ${m.totalGate} B`);
    const deferred = m.lazyFiles > 0
      ? `; lazy ${m.lazyGzBytes} B gz/${m.lazyBrBytes} B br (${m.lazyFiles} files), total ${m.totalGzBytes} B gz/${m.totalBrBytes} B br (порог ${m.totalGate})`
      : '';
    console.log(
      pad(m.name, COL.label) +
      lpad(`${m.gzBytes} B gz`, COL.gz) +
      lpad(`${m.brBytes} B br`, COL.br) +
      `  ${budget.exceeded ? `РЕГРЕССИЯ ${failures.join(', ')} (найди раздувший коммит; порог не поднимать без решения Даниила)` : `OK (порог ${m.gate})`}${deferred}`
    );
  }

  // ─── итог ─────────────────────────────────────────────────────────────

  if (hasWarnings) {
    console.log('size-gate: FAIL (см. детали выше) — CI останавливается');
    process.exit(1);
  } else {
    console.log('size-gate: PASS');
  }
}

// Запускать CLI-вывод только когда файл выполняется напрямую (`node scripts/size-gate.mjs`),
// не при импорте функций в тестах.
const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  runCli().catch((err) => {
    // Сломанный замер не имеет права выглядеть зелёным.
    console.error('size-gate: внутренняя ошибка —', err);
    process.exit(1);
  });
}
