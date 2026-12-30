/**
 * test/compiler-native-lowering.test.ts — compiler proof #208: артефакт,
 * AST-план и Vite-адаптер узкого lowering `animate(target, { opacity: N })`
 * из '@labpics/motion/native'.
 *
 * Инварианты:
 *   C1. Артефакт бит-в-бит совпадает с native SSOT (springLinear) и проходит
 *       канонический parseMotionProgramV1 (единственный оракул доверия).
 *   C2. Позитивный паттерн понижается: вызов заменяется executor-вызовом с
 *       литеральным артефактом, target-выражение остаётся байт-в-байт и
 *       вычисляется ровно один раз в исходном порядке.
 *   C3. Hostile/сомнительный AST не трансформируется вовсе (источник
 *       семантически исходный) — консервативный отказ.
 *   C4. Executor (private runtime) ведёт себя как native.animate для того же
 *       вызова: те же keyframes/timing, reduced-политика и finished-протокол.
 */

import { describe, expect, it } from 'vitest';
import { parseAstAsync } from 'vite';
import {
  COMPILED_IMPORT_SOURCE,
  compileNativeOpacityArtifact,
  nativeArtifactLiteral,
  planNativeOpacityLowering,
  type AstNode,
} from '../src/compiler/core.js';
import { motionCompiler } from '../src/compiler/vite/index.js';
import { animateCompiled } from '../src/compiler/runtime/index.js';
import { animate as nativeAnimate } from '../src/native/index.js';
import { springLinear } from '../src/native/spring-linear.js';

// ─── Хелперы ─────────────────────────────────────────────────────────────────

async function transform(code: string) {
  const plugin = motionCompiler();
  // Vite отдаёт тот же acorn-AST, что this.parse Rollup-контекста.
  const ast = await parseAstAsync(code);
  return plugin.transform.call({ parse: () => ast }, code, '/app/module.ts');
}

async function applyPlugin(code: string): Promise<string | undefined> {
  return (await transform(code))?.code;
}

async function plan(code: string) {
  const ast = await parseAstAsync(code);
  return planNativeOpacityLowering(ast as unknown as AstNode, code, nativeArtifactLiteral);
}

/** Декодер mappings v3 (обратный к VLQ-энкодеру адаптера) для карт-ассертов. */
function decodeMappings(mappings: string): [gen: number, line: number, col: number][][] {
  const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let sourceLine = 0;
  let sourceColumn = 0;
  return mappings.split(';').map((group) => {
    let genColumn = 0;
    if (group === '') return [];
    return group.split(',').map((seg) => {
      const values: number[] = [];
      let shift = 0;
      let value = 0;
      for (const char of seg) {
        const digit = CHARS.indexOf(char);
        value |= (digit & 31) << shift;
        if (digit & 32) shift += 5;
        else {
          values.push(value & 1 ? -(value >>> 1) : value >>> 1);
          shift = 0;
          value = 0;
        }
      }
      genColumn += values[0]!;
      sourceLine += values[2]!;
      sourceColumn += values[3]!;
      return [genColumn, sourceLine, sourceColumn] as [number, number, number];
    });
  });
}

const POSITIVE = `import { animate } from '@labpics/motion/native';
export function open(card) {
  return animate(card, { opacity: 1 });
}
`;

// ─── C1: артефакт ────────────────────────────────────────────────────────────

describe('compileNativeOpacityArtifact — доверенный артефакт native SSOT', () => {
  it('durationMs и cssLinear бит-в-бит равны springLinear() native', () => {
    const [durationMs, cssLinear] = springLinear();
    const artifact = compileNativeOpacityArtifact(0.25);
    expect(artifact.durationMs).toBe(durationMs);
    expect(artifact.cssLinear).toBe(cssLinear);
    expect(artifact.frame).toEqual({ opacity: 0.25 });
  });

  it('литерал артефакта детерминирован и парсится обратно', () => {
    const literal = nativeArtifactLiteral(1);
    expect(nativeArtifactLiteral(1)).toBe(literal);
    const parsed = JSON.parse(
      literal.replace(/([{,])([a-z]+):/g, '$1"$2":'),
    );
    const [duration, easing] = springLinear();
    expect(parsed).toEqual({ f: { opacity: 1 }, t: { duration, easing, fill: 'both' },
      z: { duration: 0, easing: 'linear', fill: 'both' }, l: 0, s: 0 });
  });

  it('нечисловая/неконечная opacity — ошибка сборки, не silent fallback', () => {
    expect(() => compileNativeOpacityArtifact(Number.NaN)).toThrow();
    expect(() => compileNativeOpacityArtifact(Number.POSITIVE_INFINITY)).toThrow();
  });
});

// ─── C2: позитивное понижение ────────────────────────────────────────────────

describe('статические native-вызовы', () => {
  it.each([
    undefined, {}, { duration: 0 }, { duration: 240, ease: 'ease-out' },
    { spring: { stiffness: 220, damping: 19, mass: 1 } },
    { delay: 30 }, { stagger: 20 }, { reducedMotion: false },
    { spring: { stiffness: 170, damping: 26, mass: 1 }, delay: 40, stagger: 20, reducedMotion: false },
    { duration: 120, delay: -20, stagger: 30, reducedMotion: true },
    { duration: 80, ease: 'ease-in', delay: -10, stagger: -5 },
  ])('исполняет готовый кадр как native с опциями %j', async options => {
    const frame = { translate: '120px 0', scale: 1.04, rotate: -8, opacity: '1', filter: 'blur(0px)', '--x': '"</script>\u2028' };
    const args = JSON.stringify(frame) + (options ? `, ${JSON.stringify(options)}` : '');
    const output = await applyPlugin(`import { animate } from '@labpics/motion/native';\nexport const play = get => animate(get(), ${args});`);
    expect(output).toContain('__labMotionNativeCompiled(get(), {f:');
    expect(output).not.toContain('</script>');
    const module = output!.split('\n').filter(line => !line.startsWith('import ')).join('\n');
    const fixture = module.replace('export const play =', 'export default __labMotionNativeCompiled =>');
    const { default: bind } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(fixture)}`);
    const play = bind(animateCompiled);
    const expected: JournalEntry[] = [], actual: JournalEntry[] = [];
    nativeAnimate([fakeElement(expected), fakeElement(expected)], frame, options);
    let reads = 0;
    const controls = play(() => { reads++; return [fakeElement(actual), fakeElement(actual)]; });
    expect(reads).toBe(1);
    expect(actual).toEqual(expected);
    expect(actual[0]!.frame).toBe(actual[1]!.frame);
    expect(controls).toHaveLength(2);
    expect(() => play(() => { throw Error('target'); })).toThrow('target');
  });

  it.each(['{ duration: -1 }', '{ spring: { mass: 0 } }', '{ duration: 1e999 }', '{ delay: -1e999 }', '{ stagger: 1e999 }'])('ошибка статических параметров: %s', async options => {
    await expect(applyPlugin(`import { animate } from '@labpics/motion/native'; animate(el, { rotate: 2 }, ${options})`)).rejects.toThrow();
  });
  it('вызов заменяется executor-вызовом; target остаётся байт-в-байт', async () => {
    const output = await applyPlugin(POSITIVE);
    expect(output).toBeDefined();
    expect(output).toContain('__labMotionNativeCompiled(card, {f:{opacity:1},t:');
    expect(output).toContain(
      `import { animateCompiled as __labMotionNativeCompiled } from "${COMPILED_IMPORT_SOURCE}";`,
    );
    // Исходный вызов исчез, повторного animate-идентификатора не осталось.
    expect(output).not.toContain('animate(card');
    // Исходные строки не сдвинуты: импорт дописан в конец (hoisted ESM).
    expect(output!.startsWith("import { animate } from '@labpics/motion/native';")).toBe(true);
  });

  it('несколько валидных вызовов понижаются все, литералы независимы', async () => {
    const output = await applyPlugin(`import { animate } from '@labpics/motion/native';
animate(a, { opacity: 0 });
animate(b, { opacity: 0.5 });
`);
    expect(output).toContain('(a, {f:{opacity:0},t:');
    expect(output).toContain('(b, {f:{opacity:0.5},t:');
    expect((output!.match(/__labMotionNativeCompiled\(/g) ?? []).length).toBe(2);
  });

  it('смешанный модуль: валидный понижается, динамический остаётся runtime', async () => {
    const result = await plan(`import { animate } from '@labpics/motion/native';
animate(a, { opacity: 1 });
animate(b, { opacity: level });
`);
    expect(result).toBeDefined();
    expect(result!.edits).toHaveLength(2); // одна пара правок одного вызова
    expect(result!.runtimeCalls).toBe(1);
  });
});

// ─── C3: hostile AST-negative corpus ─────────────────────────────────────────

describe('консервативный отказ: источник остаётся семантически исходным', () => {
  // Модульные отказы: план undefined целиком (доверять нечему).
  const MODULE_CASES: readonly [name: string, code: string][] = [
    ['alias-импорт', `import { animate as go } from '@labpics/motion/native'; go(el, { opacity: 1 });`],
    ['namespace-импорт', `import * as native from '@labpics/motion/native'; native.animate(el, { opacity: 1 });`],
    ['чужой пакет', `import { animate } from 'other-motion'; animate(el, { opacity: 1 });`],
    ['shadowing функцией', `import { animate } from '@labpics/motion/native';
function scope(animate) { return animate(el, { opacity: 1 }); }`],
    ['shadowing переменной', `import { animate } from '@labpics/motion/native';
{ const animate = fake; animate(el, { opacity: 1 }); }`],
    ['коллизия локального имени', `import { animate } from '@labpics/motion/native';
const __labMotionNativeCompiled = 1; animate(el, { opacity: 1 });`],
  ];

  for (const [name, code] of MODULE_CASES) {
    it(`${name} → без трансформации модуля`, async () => {
      expect(await plan(code)).toBeUndefined();
    });
  }

  // Отказ по вызову: hostile-вызов остаётся runtime, а контрольный валидный
  // в том же модуле ОБЯЗАН понизиться — пин того, что сработал именно guard
  // вызова, а не «ничего не совпало» (false-green класса нулевого матчинга).
  const PER_CALL_CASES: readonly [name: string, call: string][] = [
    ['лишний аргумент', `animate(el, { opacity: 1 }, {}, {});`],
    ['динамическая опция', `animate(el, { opacity: 1 }, { duration: ms });`],
    ['неизвестная опция', `animate(el, { opacity: 1 }, { mystery: 10 });`],
    ['delay', `animate(el, { rotate: -8 }, { delay: ms });`],
    ['stagger', `animate(el, { rotate: -8 }, { stagger: step() });`],
    ['reducedMotion', `animate(el, { rotate: -8 }, { reducedMotion: preference });`],
    ['смешанные spring и tween', `animate(el, { opacity: 1 }, { duration: 1, spring: {} });`],
    ['повтор ключа', `animate(el, { opacity: 1, 'opacity': 2 });`],
    ['прототип', `animate(el, { opacity: 1, __proto__: {} });`],
    ['спред в пружине', `animate(el, { opacity: 1 }, { spring: { ...preset } });`],
    ['нестатический второй канал', `animate(el, { opacity: 1, scale: getScale() });`],
    ['один аргумент', `animate(el);`],
    ['spread-аргумент', `animate(...args);`],
    ['spread в props', `animate(el, { ...rest });`],
    ['computed key', `animate(el, { ['opacity']: 1 });`],
    ['вычисляемый key', `animate(el, { [key]: 1 });`],
    ['getter', `animate(el, { get opacity() { return 1; } });`],
    ['unary expression', `animate(el, { rotate: -angle });`],
    ['unary plus', `animate(el, { opacity: +1 });`],
    ['переменная значением', `animate(el, { opacity: level });`],
    ['Infinity идентификатором', `animate(el, { opacity: Infinity });`],
    ['динамическая вторая property', `animate(el, { opacity: 1, scale: scale });`],
    ['shorthand property', `animate(el, { opacity });`],
    ['optional call', `animate?.(el, { opacity: 1 });`],
    ['метод вместо значения', `animate(el, { opacity() { return 1; } });`],
    ['строковый scale', `animate(el, { scale: '1' }, { duration: 10 });`],
    ['скобки вокруг callee', `(animate)(el, { opacity: 1 });`],
    ['sequence в скобках как target', `animate((x, y), { opacity: 1 });`],
    ['комментарий в тривиа-зоне', `animate(/* hostile */ el, { opacity: 1 });`],
  ];

  for (const [name, call] of PER_CALL_CASES) {
    it(`${name} → вызов остаётся runtime, контрольный понижается`, async () => {
      const result = await plan(`import { animate } from '@labpics/motion/native';
${call}
animate(ok, { opacity: 1 });
`);
      expect(result).toBeDefined();
      expect(result!.edits).toHaveLength(2); // ровно контрольный вызов
      expect(result!.runtimeCalls).toBe(1); // hostile-вызов сохранён
    });
  }

  it('re-export native не трансформируется', async () => {
    expect(await plan(`export { animate } from '@labpics/motion/native';`)).toBeUndefined();
  });

  it('отдельный export-statement: вызов понижается, native-импорт сохраняется', async () => {
    // Re-export живого биндинга обязан продолжать указывать на настоящий
    // native-animate: lowering не смеет удалять исходный импорт.
    const output = await applyPlugin(`import { animate } from '@labpics/motion/native';
export { animate };
animate(el, { opacity: 1 });
`);
    expect(output).toBeDefined();
    expect(output).toContain(`import { animate } from '@labpics/motion/native';`);
    expect(output).toContain('export { animate };');
    expect(output).toContain('__labMotionNativeCompiled(el, {f:{opacity:1},t:');
  });
});

describe('вложенные и многострочные вызовы', () => {
  it('вложенный lowerable-вызов в позиции target понижается вместе с внешним', async () => {
    const output = await applyPlugin(`import { animate } from '@labpics/motion/native';
export const r = animate(animate(x, { opacity: 1 }), { opacity: 0.5 });
`);
    expect(output).toBeDefined();
    // Оба вызова понижены, target внешнего — понижённый внутренний.
    expect(output).toContain('__labMotionNativeCompiled(__labMotionNativeCompiled(x, {f:{opacity:1},t:');
    expect((output!.match(/__labMotionNativeCompiled\(/g) ?? []).length).toBe(2);
    // Выход обязан парситься (регрессия: несортированные правки дублировали хвост).
    await expect(parseAstAsync(output!)).resolves.toBeDefined();
  });

  it('многострочный вызов (Prettier-формат) понижается со схлопыванием строк', async () => {
    const output = await applyPlugin(`import { animate } from '@labpics/motion/native';
export function open(card) {
  return animate(card, {
    opacity: 1,
  });
}
`);
    expect(output).toBeDefined();
    expect(output).toContain('__labMotionNativeCompiled(card, {f:{opacity:1},t:');
    await expect(parseAstAsync(output!)).resolves.toBeDefined();
  });
});

describe('sourcemap адаптера', () => {
  it('sources несёт id модуля и sourcesContent — байты исходника', async () => {
    const result = await transform(POSITIVE);
    expect(result!.map.sources).toEqual(['/app/module.ts']);
    expect(result!.map.sourcesContent).toEqual([POSITIVE]);
  });

  it('однострочный вызов: target и хвост строки мапятся точно', async () => {
    const result = await transform(POSITIVE);
    const decoded = decodeMappings(result!.map.mappings);
    const genLines = result!.code.split('\n');
    // 'card' в сгенерированной строке 2 обязан указывать на исходную позицию.
    const genLine = 1;
    const genCol = genLines[genLine]!.indexOf('card');
    const origCol = POSITIVE.split('\n')[1]!.indexOf('card');
    expect(genCol).toBeGreaterThan(-1);
    const hit = decoded[genLine]!.filter(([g]) => g <= genCol).at(-1)!;
    expect(hit[1]).toBe(1); // исходная строка
    expect(genCol - hit[0] + hit[2]).toBe(origCol); // точная колонка
  });

  it('многострочный вызов: строки ПОСЛЕ схлопнутого вызова мапятся верно', async () => {
    const source = `import { animate } from '@labpics/motion/native';
export function open(card) {
  return animate(card, {
    opacity: 1,
  });
}
next();
`;
    const result = await transform(source);
    const decoded = decodeMappings(result!.map.mappings);
    const genLines = result!.code.split('\n');
    const genNext = genLines.findIndex((line) => line.startsWith('next()'));
    expect(genNext).toBeGreaterThan(-1);
    // next() в исходнике — строка 6 (0-базно); карта обязана указать на неё.
    expect(decoded[genNext]![0]![1]).toBe(6);
    // Дописанный импорт executor не мапится в пользовательский код.
    const genImport = genLines.findIndex((line) => line.startsWith('import { animateCompiled'));
    expect(decoded[genImport] ?? []).toEqual([]);
  });
});

// ─── C4: executor ≡ native для того же вызова ──────────────────────────────────

interface JournalEntry {
  frame: Record<string, unknown>;
  options: Record<string, unknown>;
}

function fakeElement(journal: JournalEntry[]): Element {
  return {
    animate(frame: Record<string, unknown>, options: Record<string, unknown>) {
      journal.push({ frame, options });
      return {
        finished: new Promise(() => {}),
        addEventListener() {},
        commitStyles() {},
        cancel() {},
      };
    },
  } as unknown as Element;
}

function opacityCall(opacity: number) {
  return JSON.parse(nativeArtifactLiteral(opacity).replace(/([{,])([a-z]+):/g, '$1"$2":'));
}

describe('animateCompiled ≡ native.animate для позитивного паттерна', () => {
  it('явная политика не читает matchMedia, системная проверяется на каждом запуске', () => {
    const original = globalThis.matchMedia;
    let reads = 0;
    globalThis.matchMedia = () => ({ matches: ++reads === 1 }) as MediaQueryList;
    try {
      const journal: JournalEntry[] = [];
      const targets = new Set([fakeElement(journal), fakeElement(journal)]);
      const call = { ...opacityCall(1), l: 40, s: 20 };
      animateCompiled(targets, { ...call, r: false });
      animateCompiled(targets, { ...call, r: true });
      expect(reads).toBe(0);
      animateCompiled(targets, call);
      animateCompiled(targets, call);
      expect(reads).toBe(2);
      expect(journal.map(entry => entry.options.delay)).toEqual([40, 60, 0, 0, 0, 0, 40, 60]);
    } finally {
      if (original === undefined) delete (globalThis as { matchMedia?: unknown }).matchMedia;
      else globalThis.matchMedia = original;
    }
  });

  it('идентичные keyframes и WAAPI-опции (обычный режим)', () => {
    const nativeJournal: JournalEntry[] = [];
    const compiledJournal: JournalEntry[] = [];
    nativeAnimate(fakeElement(nativeJournal), { opacity: 0.25 });
    animateCompiled(fakeElement(compiledJournal), opacityCall(0.25));
    expect(compiledJournal).toEqual(nativeJournal);
  });

  it('reduced-motion: duration 0 и linear, как у native', () => {
    const original = globalThis.matchMedia;
    (globalThis as { matchMedia?: unknown }).matchMedia =
      () => ({ matches: true });
    try {
      const nativeJournal: JournalEntry[] = [];
      const compiledJournal: JournalEntry[] = [];
      nativeAnimate(fakeElement(nativeJournal), { opacity: 1 });
      animateCompiled(fakeElement(compiledJournal), opacityCall(1));
      expect(compiledJournal).toEqual(nativeJournal);
      expect(compiledJournal[0]!.options['duration']).toBe(0);
      expect(compiledJournal[0]!.options['easing']).toBe('linear');
    } finally {
      if (original === undefined) delete (globalThis as { matchMedia?: unknown }).matchMedia;
      else globalThis.matchMedia = original;
    }
  });

  it('finished-агрегат и controls-массив совпадают по форме', () => {
    const journal: JournalEntry[] = [];
    const controls = animateCompiled(fakeElement(journal), opacityCall(1));
    expect(Array.isArray(controls)).toBe(true);
    expect(controls).toHaveLength(1);
    expect(controls.finished).toBeInstanceOf(Promise);
  });
});
