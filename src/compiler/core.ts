/**
 * compiler/core.ts — parse-независимое ядро build-time lowering (#208).
 *
 * Статические native-вызовы: один WAAPI-кадр, готовые duration/easing.
 * Динамические данные остаются в исходном вызове.
 *
 * Оракул стандартной opacity: native SSOT (springLinear) → кандидат MotionProgram V1 →
 * parseMotionProgramV1 (единственный оракул доверия) → проекция обратно в
 * `{ frame, durationMs, cssLinear }` с обязательным bit-exact сверением
 * с исходным native-артефактом. Любое расхождение после доказанного match —
 * ошибка сборки, не silent fallback.
 *
 * Ядро не знает о Vite/Rollup: адаптеры передают ESTree-совместимый Program
 * (узлы со start/end) и применяют возвращённые байтовые правки сами.
 */

import {
  MOTION_PROGRAM_CODEC_V1,
  MOTION_PROGRAM_COMPOSITE_V1,
  MOTION_PROGRAM_DIRECTION_V1,
  MOTION_PROGRAM_FEATURE_V1,
  MOTION_PROGRAM_STANDARD_CHANNEL_V1,
  parseMotionProgramV1,
  type MotionProgramCurveV1,
  type MotionProgramV1,
} from '../internal/motion-program.js';
import { springLinear } from '../native/spring-linear.js';
import { presetToWaapi, type PresetSpec } from '../presets/index.js';
import { MotionParamError } from '../errors.js';
import { tryCompileSurfaceArtifact } from '../future-layout/artifact.js';
import { DEFAULT_SPRING } from '../internal/motion-defaults.js';
import type { SpringParams } from '../spring.js';

// ─── Артефакт ────────────────────────────────────────────────────────────────

export interface CompiledNativeOpacityArtifact {
  readonly frame: { readonly opacity: number };
  readonly durationMs: number;
  readonly cssLinear: string;
}

/** Разбор канонической linear()-строки native обратно в узлы (точный round-trip). */
function linearPoints(cssLinear: string): number[] {
  if (!cssLinear.startsWith('linear(') || !cssLinear.endsWith(')')) {
    throw new Error('lab-motion compiler: неканоническая linear()-строка native');
  }
  return cssLinear.slice(7, -1).split(',').map(Number);
}

/**
 * Строит доверенный артефакт compiled-native для `{ opacity }`-вызова.
 * Бросает (ошибка сборки) при непредставимой программе или расхождении
 * проекции с native SSOT.
 */
export function compileNativeOpacityArtifact(opacity: number): CompiledNativeOpacityArtifact {
  if (typeof opacity !== 'number' || !Number.isFinite(opacity)) {
    throw new Error('lab-motion compiler: opacity обязана быть конечным числом');
  }
  const [durationMs, cssLinear] = springLinear();
  const points = linearPoints(cssLinear);
  const count = points.length - 1;

  // Кусочно-линейная кривая V1 из тех же узлов, что CSS linear()-строка:
  // последовательные пары (offset, value), offset₀=0, offsetN=1.
  const samples: number[] = [1];
  for (let index = 0; index <= count; index++) {
    samples.push(index / count, points[index]!);
  }
  const curve = samples as unknown as MotionProgramCurveV1;

  const candidate = [
    1,
    MOTION_PROGRAM_FEATURE_V1.currentValues,
    [],
    // Индекс 0 канонически зарезервирован линейной кривой.
    [0, curve],
    [[0, MOTION_PROGRAM_STANDARD_CHANNEL_V1.opacity, 0]],
    [[
      0,
      0,
      durationMs,
      0,
      MOTION_PROGRAM_DIRECTION_V1.normal,
      0,
      MOTION_PROGRAM_COMPOSITE_V1.replace,
      [[0, 1, [0], [1, [0, opacity]], 1, MOTION_PROGRAM_CODEC_V1.scalar]],
    ]],
  ];
  // Единственный оракул доверия — канонический V1-парсер пакета.
  const program: MotionProgramV1 = parseMotionProgramV1(candidate);

  // Проекция обратно: артефакт обязан бит-в-бит совпасть с native SSOT.
  const track = program[5][0]!;
  const segment = track[7][0]!;
  const to = segment[3];
  const parsedCurve = program[3][segment[4]];
  const projected: number[] = [];
  if (parsedCurve !== 0 && parsedCurve !== undefined) {
    for (let index = 2; index < parsedCurve.length; index += 2) {
      projected.push(parsedCurve[index] as number);
    }
  }
  if (
    track[2] !== durationMs ||
    to[0] !== 1 || to[1]![0] !== 0 || to[1]![1] !== opacity ||
    `linear(${projected})` !== cssLinear
  ) {
    throw new Error('lab-motion compiler: проекция V1 разошлась с native SSOT');
  }
  return { frame: { opacity }, durationMs, cssLinear };
}

// ─── Нормализованный AST-контракт (§13.5) ────────────────────────────────────

/** Минимальный структурный узел: адаптер обязан дать type + байтовые границы. */
export interface AstNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

export interface NativeLoweringEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export interface NativeLoweringPlan {
  /** Непересекающиеся правки в порядке возрастания start. */
  readonly edits: readonly NativeLoweringEdit[];
  /** Локальное имя executor-биндинга; адаптер добавляет hoisted-импорт. */
  readonly importLocal: string;
  /** Экспортируемое имя executor'а в hoisted-импорте. */
  readonly importName: string;
  /** Субпуть executor-импорта. */
  readonly importSource: string;
  /** Число НЕтрансформированных вызовов native-animate (для manifest). */
  readonly runtimeCalls: number;
}

const NATIVE_SOURCE = '@labpics/motion/native';
export const COMPILED_IMPORT_SOURCE = '@labpics/motion/compiler/runtime';
const COMPILED_IMPORT_NAME = 'animateCompiled';
const IMPORT_LOCAL = '__labMotionNativeCompiled';

function walk(node: unknown, visit: (node: AstNode, parent: AstNode | undefined) => void, parent?: AstNode): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, parent);
    return;
  }
  if (node === null || typeof node !== 'object') return;
  const record = node as AstNode;
  if (typeof record.type !== 'string') return;
  visit(record, parent);
  for (const key of Object.keys(record)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    walk(record[key], visit, record);
  }
}

/** Identifier занимает binding-позицию (объявляет имя), а не читает его. */
function bindsName(node: AstNode, parent: AstNode | undefined, name: string): boolean {
  if (node.type !== 'Identifier' || node.name !== name || parent === undefined) return false;
  switch (parent.type) {
    case 'VariableDeclarator':
      return parent.id === node;
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ClassDeclaration':
    case 'ClassExpression':
      return parent.id === node || (parent.params as unknown[] | undefined)?.includes(node) === true;
    case 'ArrowFunctionExpression':
      return (parent.params as unknown[]).includes(node);
    case 'CatchClause':
      return parent.param === node;
    // Деструктуризация: любое появление в паттернах — binding.
    case 'ArrayPattern':
    case 'ObjectPattern':
    case 'RestElement':
    case 'AssignmentPattern':
      return true;
    case 'Property':
      // Property внутри ObjectPattern неотличим от объектного литерала без
      // scope-анализа: любое value-совпадение — сомнение → консервативный отказ.
      return parent.value === node;
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
      return parent.local === node;
    default:
      return false;
  }
}

/**
 * ImportDeclaration принадлежит Program.body: чужой планировщик не должен
 * обходить вложенные выражения. После доказанного импорта общий проход
 * сохраняет консервативную проверку затенения и коллизии executor-биндинга.
 */
function canLowerImport(program: AstNode, sourceName: string, importLocal: string | undefined, name = 'animate'): boolean {
  let importedPlain = false;
  const importNodes = new Set<AstNode>();
  for (const node of program.body as AstNode[]) {
    if (node.type !== 'ImportDeclaration') continue;
    const source = node.source as AstNode | undefined;
    if (source?.value !== sourceName) continue;
    for (const spec of (node.specifiers as AstNode[] | undefined) ?? []) {
      importNodes.add(spec);
      if (
        spec.type === 'ImportSpecifier' &&
        (spec.imported as AstNode).type === 'Identifier' &&
        (spec.imported as AstNode).name === name &&
        (spec.local as AstNode).name === name &&
        node.importKind !== 'type' && spec.importKind !== 'type'
      ) {
        importedPlain = true;
      }
    }
  }
  if (!importedPlain) return false;

  let doubt = false;
  walk(program, (node, parent) => {
    if (node.type === 'Identifier' && node.name === importLocal) doubt = true;
    if (
      node.name === name &&
      !importNodes.has(parent as AstNode) &&
      parent?.type !== 'ImportSpecifier' &&
      bindsName(node, parent, name)
    ) {
      doubt = true;
    }
  });
  return !doubt;
}

/**
 * Планирует lowering модуля. undefined — трансформировать нечего либо
 * консервативный отказ целиком (shadowing/коллизия локального имени).
 *
 * `code` — байты модуля: ядро остаётся parse-независимым, но верифицирует
 * тривиа-зоны вызова ПОБАЙТНО. Acorn (preserveParens: false) схлопывает
 * скобки вокруг callee/target в сам узел, поэтому только байтовая проверка
 * отличает `animate(el, …)` от `(animate)(el, …)` и `animate((x, y), …)` —
 * первые правки без неё производили битый или тихо неверный вывод.
 */
export function planNativeOpacityLowering(
  program: AstNode,
  code: string,
  artifactLiteral: (opacity: number) => string,
): NativeLoweringPlan | undefined {
  if (!canLowerImport(program, NATIVE_SOURCE, IMPORT_LOCAL)) return undefined;

  const edits: NativeLoweringEdit[] = [];
  let runtimeCalls = 0;

  walk(program, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee as AstNode;
    if (callee.type !== 'Identifier' || callee.name !== 'animate') return;
    if (node.optional === true) { runtimeCalls++; return; }
    const args = node.arguments as AstNode[];
    if (args.length !== 2 && args.length !== 3) { runtimeCalls++; return; }
    const [targetArg, propsArg, optionsArg] = args as [AstNode, AstNode, AstNode?];
    if (targetArg.type === 'SpreadElement') { runtimeCalls++; return; }
    // Побайтная верификация тривиа-зон: ровно `(`, `,`, `)` с пробелами.
    // Скобки вокруг callee/target, комментарии и прочая экзотика — отказ.
    if (
      !/^\s*\(\s*$/.test(code.slice(callee.end, targetArg.start)) ||
      !/^\s*,\s*$/.test(code.slice(targetArg.end, propsArg.start)) ||
      (optionsArg && !/^\s*,\s*$/.test(code.slice(propsArg.end, optionsArg.start))) ||
      !/^\s*,?\s*\)$/.test(code.slice((optionsArg ?? propsArg).end, node.end))
    ) { runtimeCalls++; return; }
    const literal = staticNativeLiteral(propsArg, optionsArg, artifactLiteral);
    if (literal === undefined) { runtimeCalls++; return; }
    edits.push(
      { start: callee.start, end: targetArg.start, replacement: `${IMPORT_LOCAL}(` },
      { start: targetArg.end, end: node.end, replacement: `, ${literal})` },
    );
  });

  if (edits.length === 0) return undefined;
  // Walk идёт в pre-order (внешний вызов раньше вложенного в target):
  // сортировка восстанавливает документированный инвариант возрастания start.
  // Пары правок вложенных вызовов лежат целиком МЕЖДУ правками внешнего и
  // после сортировки корректно понижаются вместе с ним.
  edits.sort((a, b) => a.start - b.start);
  return {
    edits,
    importLocal: IMPORT_LOCAL,
    importName: COMPILED_IMPORT_NAME,
    importSource: COMPILED_IMPORT_SOURCE,
    runtimeCalls,
  };
}

/** Только данные. Ни один байт CSS или имени канала не вставляется как исходный JS. */
function staticNativeLiteral(props: AstNode, options: AstNode | undefined, opacityLiteral: (n: number) => string): string | undefined {
  const frame = staticValue(props);
  const timing = options ? staticValue(options) : {};
  if (!isPlainRecord(frame) || !isPlainRecord(timing)) return undefined;
  const keys = Object.keys(frame);
  if (!keys.length || keys.some(key => typeof frame[key] !== 'string' && typeof frame[key] !== 'number')) return undefined;
  if (Object.keys(timing).some(key => !['spring', 'duration', 'ease', 'delay', 'stagger', 'reducedMotion'].includes(key))) return undefined;
  const { spring, duration, ease = 'ease', delay, stagger, reducedMotion } = timing;
  if ((delay !== undefined && typeof delay !== 'number') || (stagger !== undefined && typeof stagger !== 'number') ||
    (reducedMotion !== undefined && typeof reducedMotion !== 'boolean')) return undefined;
  if (!Number.isFinite(delay ?? 0) || !Number.isFinite(stagger ?? 0)) {
    throw new Error('lab-motion compiler: native delay and stagger must be finite');
  }
  if (spring !== undefined && (!isPlainRecord(spring) || Object.keys(spring).some(key =>
    !['mass', 'stiffness', 'damping'].includes(key) || typeof spring[key] !== 'number'))) return undefined;
  if (keys.some(key => typeof frame[key] === 'number' && !Number.isFinite(frame[key]))) {
    throw new Error('lab-motion compiler: non-finite native frame');
  }
  if (typeof frame.rotate === 'number') frame.rotate = `${frame.rotate}deg`;
  else if (frame.rotate !== undefined) return undefined;
  if ((frame.scale !== undefined && typeof frame.scale !== 'number') ||
    (frame.translate !== undefined && typeof frame.translate !== 'string')) return undefined;
  if (!options && keys.length === 1 && typeof frame.opacity === 'number' && !Object.is(frame.opacity, -0)) {
    return opacityLiteral(frame.opacity);
  }
  if (duration !== undefined && typeof duration !== 'number') return undefined;
  if (typeof ease !== 'string' || (duration === undefined ? timing.ease !== undefined : spring !== undefined)) return undefined;
  const [d, e] = duration === undefined ? springLinear(spring) : [duration, ease] as const;
  if (!Number.isFinite(d) || d < 0) throw new Error('lab-motion compiler: invalid native duration');
  // JSON.stringify теряет знак -0; JS-литерал сохраняет его и в WebIDL-журнале.
  const fields = keys.map(key => `${JSON.stringify(key)}:${Object.is(frame[key], -0) ? '-0' : JSON.stringify(frame[key])}`);
  return frameLiteral(`{${fields.join(',')}}`, d, e, delay, stagger, reducedMotion);
}

export function frameLiteral(frame: string, duration: number, ease: string, delay: number = 0, stagger: number = 0, reduced?: boolean): string {
  const number = (n: number): string => Object.is(n, -0) ? '-0' : String(n);
  const policy = reduced === undefined ? '' : `,r:${reduced}`;
  const normal = `{duration:${number(duration)},easing:${JSON.stringify(ease)},fill:"both"}`;
  const terminal = '{duration:0,easing:"linear",fill:"both"}';
  return `{f:${frame},t:${reduced ? terminal : normal},z:${terminal},l:${number(delay)},s:${number(stagger)}${policy}}`
    .replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

/** Компактный литерал артефакта для инъекции в код (детерминированный). */
export function nativeArtifactLiteral(opacity: number): string {
  const artifact = compileNativeOpacityArtifact(opacity);
  return frameLiteral(`{opacity:${artifact.frame.opacity}}`, artifact.durationMs, artifact.cssLinear);
}

// ─── Surface lowering: animate(..., { layout: 'project' }) ───────────────────
//
// Спека «COMPILER»: versioned surface program, immutable representation,
// untrusted input rejection, conservative lowering — любое сомнение оставляет
// корректный runtime path. Lowering НЕ читает solver/parser (erasure): валидация
// пружины выполняется локальными числовыми инвариантами, а полный сертификат
// остаётся за tryCompileSurfaceArtifact в runtime.

/** Любой не-литерал: сомнение → консервативный отказ. */
export interface SurfaceDynamicNode {
  readonly kind: string;
  readonly name?: string;
}

export interface SurfaceIdentifierNode {
  readonly kind: 'identifier';
  readonly name: string;
}

export type SurfaceCallTarget = SurfaceIdentifierNode | SurfaceDynamicNode;

export interface SurfaceCallInput {
  readonly callee: unknown;
  readonly target: unknown;
  readonly props: unknown;
  readonly options?: unknown;
}

export interface SurfaceSpringRecord {
  readonly mass: number;
  readonly stiffness: number;
  readonly damping: number;
  readonly velocity?: number;
}

/** Versioned IR: explicit named successor contract, не ad-hoc trusted object. */
export interface SurfaceProgram {
  readonly version: 'surface/1';
  readonly target: { readonly kind: 'identifier'; readonly name: string };
  readonly fromWidth: number;
  readonly toWidth: number;
  readonly spring?: SurfaceSpringRecord;
  readonly inputPolicy?: 'finish' | 'cancel' | 'block';
  readonly scrollAnchor?: 'preserve-start' | 'none';
  readonly hasOnFrame?: boolean;
}

export type SurfaceLoweringResult =
  | { readonly lowered: true; readonly program: SurfaceProgram }
  | { readonly lowered: false; readonly reason: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Любой AST-узел (kind-запись) в выражающей позиции — динамика/сомнение. */
function hasKind(value: unknown): boolean {
  return isPlainRecord(value) && typeof value['kind'] === 'string';
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

const reject = (reason: string): SurfaceLoweringResult => ({ lowered: false, reason });

/**
 * Консервативное понижение одного вызова animate(..., { layout: 'project' }).
 * Любое сомнение (динамический аргумент, не-width-канал, нечисловые/неположительные
 * концы, NaN/Infinity, динамическая пружина, неизвестная политика) оставляет
 * корректный runtime path — возврат lowered:false с причиной.
 */
export function lowerSurfaceCall(input: SurfaceCallInput): SurfaceLoweringResult {
  if (input === null || typeof input !== 'object') return reject('input-not-call');
  if (input.callee !== 'animate') return reject('callee-not-animate');

  // Optional call / alias / namespace import выражаются не-plain callee.
  const target = input.target;
  if (!isPlainRecord(target) || target['kind'] !== 'identifier' || typeof target['name'] !== 'string') {
    return reject('target-dynamic');
  }

  const props = input.props;
  if (hasKind(props)) return reject('props-not-static');
  if (!isPlainRecord(props)) return reject('props-not-static');
  const keys = Object.keys(props);
  // Ровно один канал width: spread/computed key/duplicate key/getter — сомнение.
  if (keys.length !== 1 || keys[0] !== 'width') return reject('props-not-width');
  const width = props['width'];
  if (!Array.isArray(width) || width.length !== 2) return reject('width-not-pair');
  const fromWidth = width[0];
  const toWidth = width[1];
  if (hasKind(fromWidth) || hasKind(toWidth)) return reject('width-dynamic');
  if (typeof fromWidth !== 'number' || typeof toWidth !== 'number') return reject('width-not-numeric');
  if (!Number.isFinite(fromWidth) || !Number.isFinite(toWidth)) return reject('width-not-finite');
  if (fromWidth <= 0 || toWidth <= 0) return reject('width-not-positive');

  const options = input.options;
  const program: SurfaceProgram = {
    version: 'surface/1',
    target: { kind: 'identifier', name: target['name'] as string },
    fromWidth,
    toWidth,
  } as SurfaceProgram;

  // Режим всегда явный: surface-понижение существует только для
  // animate(..., { layout: 'project' }); отсутствие опций — сомнение.
  if (!isPlainRecord(options) || options['layout'] !== 'project') return reject('layout-not-project');

  // Неизвестные ключи options — сомнение: runtime исполняет их, а lowered-
  // программа нет (скрытая дивергенция семантики). Fail-closed reject.
  for (const key of Object.keys(options)) {
    if (key !== 'layout' && key !== 'spring' && key !== 'inputPolicy'
      && key !== 'scrollAnchor' && key !== 'onFrame') {
      return reject('options-unknown-key');
    }
  }

  const spring = options['spring'];
  if (spring !== undefined) {
    if (hasKind(spring)) return reject('spring-not-static');
    if (!isPlainRecord(spring)) return reject('spring-not-static');
    for (const key of Object.keys(spring)) {
      if (key !== 'mass' && key !== 'stiffness' && key !== 'damping' && key !== 'velocity') {
        return reject('spring-unknown-key');
      }
    }
    const mass = spring['mass'];
    const stiffness = spring['stiffness'];
    const damping = spring['damping'];
    const velocity = spring['velocity'];
    if (hasKind(mass) || hasKind(stiffness) || hasKind(damping) || hasKind(velocity)) {
      return reject('spring-dynamic');
    }
    if (
      typeof mass !== 'number' || typeof stiffness !== 'number' || typeof damping !== 'number'
      || !Number.isFinite(mass) || !Number.isFinite(stiffness) || !Number.isFinite(damping)
      || mass <= 0 || stiffness <= 0 || damping < 0
    ) {
      return reject('spring-invalid');
    }
    // Ненулевая начальная скорость меняет траекторию, а runtime-путь берёт её
    // из живого наблюдателя; у executor'а наблюдателя нет — сомнение → отказ.
    if (velocity !== undefined && velocity !== 0) {
      return reject('velocity-not-executable');
    }
    (program as { spring?: SurfaceSpringRecord }).spring = { mass, stiffness, damping };
  }

  // Политики ввода и скролла принимались в программу, но артефакт их не
  // сериализовал, а executor не исполнял — латентная дивергенция. Fail-closed:
  // любое их наличие оставляет корректный runtime-вызов.
  if (options['inputPolicy'] !== undefined) {
    return reject('input-policy-not-executable');
  }
  if (options['scrollAnchor'] !== undefined) {
    return reject('scroll-anchor-not-executable');
  }

  const onFrame = options['onFrame'];
  if (onFrame !== undefined) {
    if (hasKind(onFrame)) return reject('onframe-dynamic');
    if (typeof onFrame !== 'function') return reject('onframe-not-function');
    (program as { hasOnFrame?: boolean }).hasOnFrame = true;
  }

  return { lowered: true, program: deepFreeze(program) };
}

// ─── Surface lowering: build-time сертификат и план байтовых правок ──────────

export const SURFACE_IMPORT_SOURCE = '@labpics/motion/compiler/surface';
const SURFACE_IMPORT_NAME = 'runSurface';
const SURFACE_LOCAL = '__labMotionSurface';
const ANIMATE_SOURCE = '@labpics/motion/animate';

/**
 * Литерал сертифицированного артефакта для инжекта в код потребителя.
 * Сертификация НА СБОРКЕ: позитивность (minWidth>0) и reciprocal-бюджет
 * ≤0.25 CSS px доказаны tryCompileSurfaceArtifact, иначе undefined —
 * вызов остаётся на корректном runtime path (fail-closed, как в спеке).
 */
export function surfaceArtifactLiteral(program: SurfaceProgram): string | undefined {
  const spring: SpringParams = program.spring === undefined
    ? DEFAULT_SPRING
    : {
      mass: program.spring.mass,
      stiffness: program.spring.stiffness,
      damping: program.spring.damping,
    };
  const artifact = tryCompileSurfaceArtifact(
    spring,
    program.fromWidth,
    program.toWidth,
    undefined,
    undefined,
    program.spring?.velocity ?? 0,
  );
  if (artifact === undefined) return undefined;
  // P, Q и смесь A сериализуются из ОДНОГО SSOT (tryCompileSurfaceArtifact).
  // Их производители эмитят строго возрастающие явные позиции: P сохраняет
  // порядок уникальных адаптивных отсчётов, Q/A проходят по тем же границам,
  // а середина подразделения допускается только строго внутри интервала.
  // Поэтому повторный O(stops) разбор трёх уже сертифицированных CSS-строк
  // не добавляет защиты с отказом при сомнении; инвариант держит доменная проверка.
  return `{w0:${program.fromWidth},w1:${program.toWidth},d:${artifact.durationMs},`
    + `p:${JSON.stringify(artifact.easing)},q:${JSON.stringify(artifact.reciprocalEasing)},`
    + `a:${JSON.stringify(artifact.blendEasing)}}`;
}

/** Статический литерал AST → plain-значение; undefined = сомнение. */
function staticValue(node: AstNode): unknown {
  if (node.type === 'Literal') {
    const value = node.value;
    return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' ? value : undefined;
  }
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    const arg = node.argument as AstNode;
    if (arg.type === 'Literal' && typeof arg.value === 'number') return -arg.value;
    return undefined;
  }
  if (node.type === 'ArrayExpression') {
    const elements = node.elements as Array<AstNode | null>;
    const out: unknown[] = [];
    for (const element of elements) {
      if (element === null || element.type === 'SpreadElement') return undefined;
      const value = staticValue(element);
      if (value === undefined) return undefined;
      out.push(value);
    }
    return out;
  }
  if (node.type === 'ObjectExpression') {
    const out: Record<string, unknown> = Object.create(null);
    for (const property of node.properties as AstNode[]) {
      if (
        property.type !== 'Property' || property.kind !== 'init'
        || property.method === true || property.computed === true || property.shorthand === true
      ) return undefined;
      const key = property.key as AstNode;
      const name: string | undefined = key.type === 'Identifier'
        ? String(key.name)
        : key.type === 'Literal' && typeof key.value === 'string' ? key.value
          : undefined;
      if (name === undefined || name === '__proto__' || Object.hasOwn(out, name)) return undefined;
      const value = staticValue(property.value as AstNode);
      if (value === undefined) return undefined;
      out[name] = value;
    }
    return out;
  }
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') {
    // Нижится только флаг наличия (hasOnFrame); тело не исполняется.
    return (): void => {};
  }
  return undefined;
}

/** Only fold the public data conversion, never a call which owns playback.
 * Literal tracks exclude the function placeholder used by surface analysis.
 * Invalid specs keep their synchronous, catchable MotionParamError at runtime. */
export function planPresetLowering(program: AstNode, code: string): NativeLoweringEdit[] {
  const edits: NativeLoweringEdit[] = [];
  if (!canLowerImport(program, '@labpics/motion/presets', undefined, 'presetToWaapi')) return edits;
  // A replacement beginning with '(' after ASI could bind to the previous
  // statement. Leave calls starting a statement (including member chains) alone.
  const statementStarts = new Set<number>();
  walk(program, node => {
    if (node.type === 'ExpressionStatement') statementStarts.add(node.start);
    if (node.type !== 'CallExpression' || node.optional || statementStarts.has(node.start)) return;
    const callee = node.callee as AstNode;
    if (callee.type !== 'Identifier' || callee.name !== 'presetToWaapi') return;
    const args = node.arguments as AstNode[];
    if (args.length !== 1 || args[0]!.type !== 'ObjectExpression' ||
      !/^\s*\(\s*$/.test(code.slice(callee.end, args[0]!.start)) ||
      !/^\s*,?\s*\)$/.test(code.slice(args[0]!.end, node.end))) return;
    const spec = staticValue(args[0]!);
    if (!isPlainRecord(spec) || !Array.isArray(spec.tracks) ||
      Object.keys(spec).some(k => !['duration', 'delay', 'repeat', 'repeatType', 'repeatDelay', 'tracks'].includes(k)) ||
      !spec.tracks.every(track => isPlainRecord(track) && Array.isArray(track.values) &&
        (track.times === undefined || Array.isArray(track.times)) &&
        Object.keys(track).every(k => ['property', 'values', 'times'].includes(k)))) return;
    try {
      const artifact = presetToWaapi(spec as unknown as PresetSpec);
      // JSON would silently turn -0 into 0 and Infinity into null.
      let exact = true;
      const literal = JSON.stringify(artifact, (_, value) => {
        if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) exact = false;
        return value;
      });
      if (exact) edits.push({ start: node.start, end: node.end, replacement: `(${literal})` });
    } catch (error) {
      if (!(error instanceof MotionParamError)) throw error;
    }
  });
  return edits;
}

/** Динамический аргумент: маркер, который lowerSurfaceCall отвергает. */
const dynamicNode = (): { kind: string } => ({ kind: 'dynamic' });

/**
 * Планирует lowering surface-вызовов модуля (import { animate } из
 * '@labpics/motion/animate'). undefined — трансформировать нечего либо
 * консервативный отказ (shadowing/коллизия имени). Вызовы с onFrame НЕ
 * нижятся: у compiled-executor'а нет observer-часа (семантика кадра
 * остаётся за runtime path). Несертифицируемый артефакт (позитивность/
 * бюджет недоказуемы) тоже остаётся на runtime path.
 */
export function planSurfaceLowering(
  program: AstNode,
  code: string,
): NativeLoweringPlan | undefined {
  if (!canLowerImport(program, ANIMATE_SOURCE, SURFACE_LOCAL)) return undefined;

  const edits: NativeLoweringEdit[] = [];
  let runtimeCalls = 0;

  walk(program, (node, parent) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee as AstNode;
    if (callee.type !== 'Identifier' || callee.name !== 'animate') return;
    // Наблюдаемая эквивалентность контролов compiled-пути НЕ доказана
    // (committed/ready/state/tier/play/pause/seek у executor'а нет), поэтому
    // понижается ТОЛЬКО доказанно неиспользуемый результат — голый
    // expression statement. Присваивание, return, await, чтение свойства,
    // аргумент, optional chaining — всё остаётся runtime-вызовом.
    if (parent?.type !== 'ExpressionStatement') { runtimeCalls++; return; }
    if (node.optional === true) { runtimeCalls++; return; }
    const args = node.arguments as AstNode[];
    if (args.length !== 3) { runtimeCalls++; return; }
    const [targetArg, propsArg, optionsArg] = args as [AstNode, AstNode, AstNode];
    if (targetArg.type === 'SpreadElement' || propsArg.type === 'SpreadElement'
      || optionsArg.type === 'SpreadElement') { runtimeCalls++; return; }

    const target = targetArg.type === 'Identifier'
      ? { kind: 'identifier' as const, name: targetArg.name as string }
      : dynamicNode();
    const props = propsArg.type === 'ObjectExpression'
      ? staticValue(propsArg) ?? dynamicNode()
      : dynamicNode();
    const options = optionsArg.type === 'ObjectExpression'
      ? staticValue(optionsArg) ?? dynamicNode()
      : dynamicNode();

    const result = lowerSurfaceCall({ callee: 'animate', target, props, options });
    if (!result.lowered) { runtimeCalls++; return; }
    // onFrame требует observer-час runtime-пути; executor его не несёт.
    if (result.program.hasOnFrame === true) { runtimeCalls++; return; }
    const literal = surfaceArtifactLiteral(result.program);
    if (literal === undefined) { runtimeCalls++; return; }

    // Побайтная верификация тривиа-зон (как в native-плане): скобки/запятые.
    if (
      !/^\s*\(\s*$/.test(code.slice(callee.end, targetArg.start)) ||
      !/^\s*,\s*$/.test(code.slice(targetArg.end, propsArg.start)) ||
      !/^\s*,\s*$/.test(code.slice(propsArg.end, optionsArg.start)) ||
      !/^\s*\)$/.test(code.slice(optionsArg.end, node.end))
    ) { runtimeCalls++; return; }
    edits.push(
      { start: callee.start, end: targetArg.start, replacement: `${SURFACE_LOCAL}(` },
      { start: targetArg.end, end: node.end, replacement: `, ${literal})` },
    );
  });

  if (edits.length === 0) return undefined;
  edits.sort((a, b) => a.start - b.start);
  return {
    edits,
    importLocal: SURFACE_LOCAL,
    importName: SURFACE_IMPORT_NAME,
    importSource: SURFACE_IMPORT_SOURCE,
    runtimeCalls,
  };
}
