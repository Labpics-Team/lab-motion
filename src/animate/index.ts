/**
 * animate/index.ts — одно-строчный DOM-фасад (subpath ./animate).
 *
 * Subpath export: import { animate } from '@labpics/motion/animate'
 *
 * ЗАЧЕМ: one-liner для частого DOM-сценария — `animate(el, { x: 100 })` вместо
 * ручной сборки MotionValue/drive/CompositorSpring. Это не обещание полного
 * совпадения с Motion/Anime.js. Фасад НЕ добавляет физики:
 * вся математика — существующие ядро и субпути (см. карту ниже), здесь только
 * DOM-склейка (цели, каналы, реестр прерываний, маршрутизация путей).
 *
 * Карта переиспользования (ядро не тронуто ни байтом):
 *   ./compositor — readCompositorSpring (аналитика кадра и C¹-ретаргета),
 *                  compileSpringPlan (WAAPI-план), resolveCompositorTier (авто-tier);
 *   ./value      — parse/interpolate (цвета/юниты), buildTransform (шортхенды);
 *   internal defaults — тот же SSOT, что spring.default/duration.base/easing.standard;
 *   ./stagger    — каскад задержек (число = gap, конфиг — как есть).
 *
 * Маршрутизация (авто-tier, решение на вызов):
 *   reduced       → единая снап-политика пакета (мгновенный финал, без кадров);
 *   compositor    → пружина или кадры с easing.standard на transform/opacity
 *                   → один Element.animate на поверхность без покадрового JS;
 *   иначе         → main-thread rAF-микроцикл (та же замкнутая форма).
 *
 * Инварианты (наследуют ядро): SSR-safe импорт (DOM — только в вызове,
 * селектор резолвится через document.querySelectorAll В МОМЕНТ вызова);
 * финитность (NaN/∞ → ранний MotionParamError, в стиль не эмитятся);
 * детерминизм (время только через инжектируемый requestFrame/now/setTimer);
 * повторный animate на том же элементе/свойстве — прерывание с подхватом
 * скорости (канон MotionValue smooth-pickup, C¹ на обоих путях).
 */

import {
  type SetTimerFn,
} from '../compositor/core.js';
import {
  prefersReduced,
  resolveCompositorTierCodeFromCapability,
  type CompositorTierCode,
} from '../compositor/detect.js';
import {
  DEFAULT_TOLERANCE,
  tryCompileSpringExecutionArtifactTupleUnchecked,
  type SpringExecutionArtifactTuple,
} from '../compositor/curve.js';
import { MotionParamError } from '../errors.js';
import {
  tryRouteSurfaceTransition,
  type SurfaceRouteControls,
} from '../future-layout/route.js';
import {
  DEFAULT_DURATION_MS,
  DEFAULT_SPRING,
  STANDARD_EASING,
} from '../internal/motion-defaults.js';
import { type SpringParams, validateSpringForFrameLoop } from '../spring.js';
import type { StaggerOptions } from '../stagger/index.js';
import { scheduleStagger } from '../stagger/scheduler.js';
import {
  bindGroup,
  settleChannels,
  storeChannels,
  writeChannels,
  groupRecord,
  parseProps,
  sharedV0,
  type AnimatableElement,
  type BoundGroup,
  type GroupKey,
  type GroupOwner,
  type GroupRecord,
} from './channels.js';
import {
  MainUnit,
  type Ease,
  type Tween,
  type MotionMode,
  type RequestFrameFn,
} from './main-unit.js';
import { surfaceBatchFor, type SurfaceBatch } from './surface-batch.js';
import {
  collectBoundedArrayLike,
  requireAnimateOptions,
  requireAnimateProps,
} from './targets.js';
import { WaapiUnit, type WaapiTarget } from './waapi-unit.js';

// ─── Публичные типы ──────────────────────────────────────────────────────────

export type { AnimatableElement };

/** Цель: элемент, список (Array/NodeList) или CSS-селектор (резолв в вызове). */
export type AnimateTarget =
  | AnimatableElement
  | string
  | ArrayLike<AnimatableElement>
  | readonly AnimatableElement[];

/** Цель или [from, …, to]. Явный старт отключает подхват; от трёх кадров включается tween. */
export type AnimatePropValue =
  | number
  | string
  | readonly [number | string, number | string, ...(number | string)[]];

/** Каналы движения: transform-шортхенды, opacity, любые CSS-свойства. */
export type AnimateProps = Record<string, AnimatePropValue>;

/** Опции animate(). spring и duration/ease взаимоисключающие. */
export interface AnimateOptions {
  /** Пружина по умолчанию для цели или пары; несовместима с тремя и более кадрами. */
  readonly spring?: SpringParams | undefined;
  /** Длительность tween (мс). Задана → режим tween (дефолт ease: standard). */
  readonly duration?: number | undefined;
  /** Одна функция для всех сегментов или N−1 функций для N кадров каждого свойства. */
  readonly ease?: Ease | readonly Ease[] | undefined;
  /** N неубывающих долей длительности от 0 до 1. Совпадение внутри — скачок вправо. */
  readonly times?: readonly number[] | undefined;
  /** Задержка старта (мс, ≥ 0) — всем целям. */
  readonly delay?: number | undefined;
  /** Каскад для многих целей: число = gap (мс) или конфиг ./stagger. */
  readonly stagger?: number | StaggerOptions | undefined;
  /** Вызывается один раз, когда ВСЕ цели осели естественно (не cancel). */
  readonly onComplete?: (() => void) | undefined;
  /** Шов кадра main-пути (детерминизм тестов). Дефолт: rAF / setTimeout-шим. */
  readonly requestFrame?: RequestFrameFn | undefined;
  /** Шов reduced-motion. Дефолт: globalThis.matchMedia (если среда умеет). */
  readonly matchMedia?: ((query: string) => { matches: boolean }) | undefined;
  /** Часы (мс) compositor-пути. Дефолт: performance.now / Date.now. */
  readonly now?: (() => number) | undefined;
  /** Таймер compositor-finished. Дефолт: setTimeout/clearTimeout. */
  readonly setTimer?: SetTimerFn | undefined;
  /** Future Layout: 'project' маршрутизирует width-only цель в сопряжённые
   * поверхности (контролы расширяются ready/committed/state/tier). */
  readonly layout?: 'project' | undefined;
  /** Future Layout: observer-подписка на кадры сопряжённой поверхности
   * (1 callback на доставленный кадр, ноль аллокаций кадра). */
  readonly onFrame?: ((frame: {
    readonly time: number;
    readonly progress: number;
    readonly width: number;
    readonly velocity: number;
    readonly delta: number;
  }) => void) | undefined;
  /** Внутренний шов (conformance): VT host surface-транзакции. */
  readonly host?: unknown;
  /** Внутренний шов (conformance): чтение сертифицированной pseudo-модели. */
  readonly readPseudoModel?: unknown;
  /** Внутренний шов (conformance): барьер commit surface-транзакции. */
  readonly commitBarrier?: unknown;
}

/** Контролы прогона (для группы целей — агрегированные). */
export interface AnimateControls {
  /** Резолвится при завершении всех целей (естественном или прерывании). */
  readonly finished: Promise<void>;
  /** Возобновить после pause(). */
  play(): void;
  /** Заморозить в текущей позиции (кадры не эмитятся). */
  pause(): void;
  /** Перемотать к конечному времени (мс); пауза сохраняется, нефинитное игнорируется. */
  seek(tMs: number): void;
  /** Остановить в текущей позиции; finished резолвится. */
  cancel(): void;
  /** Алиас cancel() (канон driver). */
  stop(): void;
}

// ─── Внутренние контракты ────────────────────────────────────────────────────

/** Общий интерфейс юнитов обоих движков (fan-out контролов). */
interface UnitControls {
  _commit?(): void;
  play(): void;
  pause(): void;
  seek(tMs: number): void;
  cancel(): void;
}

// Снимок constructor берётся при загрузке модуля: lifecycle создаётся после
// host-effects и потому не может доверять поздней подмене globalThis.Promise.
const INTRINSIC_PROMISE = Promise;

function reportHostError(error: unknown): void {
  try { globalThis.reportError?.(error); } catch { /* Отчёт не владеет lifecycle. */ }
}

// Promise ассимилирует thenable отдельной внутренней job. Так сохраняется
// публичный порядок без доверия к заменяемому host-шву queueMicrotask.
const ASYNC_FINISH = {
  then(resolve: () => void): void { resolve(); },
} as unknown as PromiseLike<void>;

function releaseTransition(rec: GroupRecord, owner: GroupOwner | undefined): void {
  rec._transition = false;
  // User onComplete при release не должен скрыть исходный host-сбой successor.
  try { owner?._commit?.(); } catch { /* owner уже терминализирован */ }
}

// ─── Дефолтные швы (читаются в вызове — SSR-safe) ────────────────────────────

function defaultNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf !== undefined && typeof perf.now === 'function') return perf.now();
  return Date.now();
}

function defaultSetTimer(cb: () => void, ms: number): () => void {
  const h = setTimeout(cb, ms);
  return () => clearTimeout(h);
}

// ─── Разбор опций ────────────────────────────────────────────────────────────

function resolveMode(options: AnimateOptions, input: SpringParams | undefined): MotionMode {
  const durationInput = options.duration;
  const easeInput = options.ease;
  const times = options.times;
  if (durationInput !== undefined || easeInput !== undefined || times !== undefined) {
    if (input !== undefined) throw new MotionParamError('LM136');
    const durationMs = durationInput ?? DEFAULT_DURATION_MS;
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      throw new MotionParamError('LM137');
    }
    const offsets = Array.isArray(times) ? collectBoundedArrayLike(times) as number[] : undefined;
    const curves = Array.isArray(easeInput) ? collectBoundedArrayLike(easeInput) as Ease[] : undefined;
    if (times !== undefined && (!offsets || offsets[0] !== 0 || offsets.at(-1) !== 1 ||
      offsets.some((t, i) => !Number.isFinite(t) || t < offsets[i - 1]!))) {
      throw new MotionParamError('LM141');
    }
    if (curves
      ? !curves.length || curves.some(f => typeof f !== 'function') || offsets && offsets.length !== curves.length + 1
      : easeInput !== undefined && typeof easeInput !== 'function') {
      throw new MotionParamError('LM138');
    }
    return {
      _type: 'tween', _durationMs: durationMs,
      _ease: typeof easeInput === 'function' ? easeInput : STANDARD_EASING,
      _times: offsets, _curves: curves,
    };
  }
  // Внутренний snapshot не даёт мутации caller-owned объекта сменить физику живого рана
  // после однократного чтения и валидации; кадровый hot-path может быть unchecked.
  const source = input ?? DEFAULT_SPRING;
  const spring = {
    mass: source.mass,
    stiffness: source.stiffness,
    damping: source.damping,
  };
  validateSpringForFrameLoop(spring);
  return { _type: 'spring', _spring: spring };
}

function resolveDelay(input: number | undefined): number {
  const delay = input ?? 0;
  if (!Number.isFinite(delay) || delay < 0) {
    throw new MotionParamError('LM139');
  }
  return delay;
}

// ─── Резолв целей (в момент вызова — SSR-safe импорт) ────────────────────────

function isElementLike(t: unknown): t is AnimatableElement {
  const style = (t as { style?: unknown } | null)?.style as
    | { setProperty?: unknown; getPropertyValue?: unknown }
    | undefined;
  return (
    style !== undefined &&
    style !== null &&
    typeof style.setProperty === 'function' &&
    typeof style.getPropertyValue === 'function'
  );
}

function resolveTargets(target: unknown, scope?: () => AnimateScopeRoot | undefined): AnimatableElement[] | undefined {
  let source = target;
  if (typeof target === 'string') {
    const doc = scope ? scope() : globalThis.document;
    if (scope && !doc) return undefined;
    const query = doc?.querySelectorAll;
    if (doc === undefined || typeof query !== 'function') {
      throw new MotionParamError('LM149');
    }
    source = query.call(doc, target);
    if (scope && !scope()) return undefined;
  }
  // Валидная прямая цель побеждает случайное/hostile поле length.
  if (isElementLike(source)) return [source];
  const snapshot = collectBoundedArrayLike(source);
  if (!snapshot.every(isElementLike)) throw new MotionParamError('LM147');
  return snapshot as AnimatableElement[];
}

// ─── Снап (единая reduced-политика пакета: мгновенный финал, без кадров) ─────

function writeSnap(el: AnimatableElement, group: GroupKey, bound: BoundGroup): void {
  settleChannels(bound);
  writeChannels(el, group, bound);
}

/**
 * Полностью прочитанная группа. Tuple остаётся внутри plan/read→commit границы,
 * поэтому package не платит за повторные runtime property-имена каждого entry.
 */
type PlannedGroup = readonly [
  el: AnimatableElement,
  group: GroupKey,
  record: ReturnType<typeof groupRecord>,
  bound: BoundGroup,
  delayMs: number,
  /** Tier 3 — reduced, undefined — main, tuple или tween — compositor. */
  execution: SpringExecutionArtifactTuple | Extract<CompositorTierCode, 3> | Tween | undefined,
];

// ─── animate ─────────────────────────────────────────────────────────────────

/**
 * Анимирует элемент(ы) к целям props одной строкой.
 *
 * @param target  Element | список | CSS-селектор (резолв в момент вызова).
 * @param props   Каналы: x/y/scale/rotate/… (шортхенды transform), opacity,
 *                любые CSS-свойства; значение — цель или минимум два кадра.
 * @param options { spring } ИЛИ { duration, times, ease }; delay; stagger; onComplete.
 * @example animate('.dot', { x: [0, 120, 0] }, { duration: 800, times: [0, .3, 1] })
 * @returns Контролы { finished, play, pause, seek, cancel, stop }.
 * @deprecated Для нового кода используйте animate из корневого @labpics/motion.
 * @throws {MotionParamError} рано, ДО записей в стиль: не-конечные числа,
 *         'transform' целиком, конфликт режимов, селектор без document.
 */
export function animate(
  target: AnimateTarget,
  props: AnimateProps,
  options: AnimateOptions = {},
): AnimateControls {
  return run(target, props, options);
}

function run(
  target: AnimateTarget,
  props: AnimateProps,
  options: AnimateOptions = {},
  scope?: () => AnimateScopeRoot | undefined,
): AnimateControls {
  // Future Layout (явный layout:'project'): консервативный маршрутизатор —
  // сомнение оставляет обычный runtime path без подмены семантики.
  options = requireAnimateOptions(options);
  const surfaceRoute: SurfaceRouteControls | undefined = tryRouteSurfaceTransition(
    target,
    props as unknown as Record<string, unknown>,
    options as unknown as Record<string, unknown>,
  );
  if (surfaceRoute !== undefined) return surfaceRoute;

  // Остальная валидация — вся ДО побочных эффектов (ноль записей при броске).
  const spring = options.spring;
  let mode = resolveMode(options, spring);
  const baseDelay = resolveDelay(options.delay);
  const staggerInput = options.stagger;
  if (typeof staggerInput === 'number') resolveDelay(staggerInput);
  const topology = mode._type === 'tween'
    ? mode._times?.length ?? (mode._curves && mode._curves.length + 1) : undefined;
  const groups = parseProps(requireAnimateProps(props), topology, spring !== undefined);
  if (mode._type === 'spring' && groups._multi) {
    mode = { _type: 'tween', _durationMs: DEFAULT_DURATION_MS, _ease: STANDARD_EASING };
  }
  const els = resolveTargets(target, scope);
  if (!els) return animate([], {});
  let targetDelays: number[] | undefined;
  if (staggerInput !== undefined) {
    targetDelays = typeof staggerInput === 'number'
      ? scheduleStagger(els.length, true, staggerInput)
      : scheduleStagger(
        els.length,
        true,
        staggerInput.gap,
        staggerInput.from,
        staggerInput.easing,
        staggerInput.grid?.columns,
        staggerInput.reducedMotion,
      );
    // scheduleStagger сигнализирует нечисловой/переполненный offset через NaN;
    // сумма двух конечных чисел всё ещё может overflow. Сворачиваем base в
    // принадлежащий фасаду буфер до plan/read и любого host-effect.
    for (let i = 0; i < targetDelays.length; i++) {
      targetDelays[i] = resolveDelay(baseDelay + targetDelays[i]!);
    }
  }

  // Accessibility policy — один snapshot на aggregate. Он сохраняет единый
  // plan и не читает hostile capability целей, когда движение запрещено.
  const reduced = els.length > 0 && prefersReduced(options.matchMedia ??
    (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia);
  const now = options.now ?? defaultNow;
  const setTimer = options.setTimer ?? defaultSetTimer;
  // 2. Фаза plan/read: читаем и привязываем ВСЕ цели до первой мутации.
  //    bindGroup снимает живой state, но не прерывает владельца. Поэтому ни
  //    поздний DOM-read, ни ошибка привязки не оставят ранние цели уже
  //    запущенными; браузер также не увидит чередование read→write→read.
  const plan: PlannedGroup[] = [];
  for (let i = 0; i < els.length; i++) {
    const el = els[i]!;
    const delayMs = targetDelays?.[i] ?? baseDelay;
    const tier = reduced
      ? 3
      : resolveCompositorTierCodeFromCapability(
        typeof (el as Partial<WaapiTarget>).animate === 'function',
        options.requestFrame,
      );
    for (const [group, list] of groups) {
      const rec = groupRecord(el, group);
      const bound = bindGroup(el, group, list, rec);
      let execution: PlannedGroup[5];
      const channels = bound._numeric;
      if (tier === 3) execution = tier;
      else if (tier < 2 && channels.length) {
        if (mode._type === 'tween') {
          const n = channels[0]!._stops?.length ?? 0;
          // WAAPI выбирает последний кадр даже при offset=0. Для нашего точного
          // первого кадра и разной сетки осей оставляем общий main sampler.
          if (n > 2 && mode._ease === STANDARD_EASING && !mode._curves && mode._times?.[1] !== 0 &&
            channels.every(ch => ch._stops?.length === n)) execution = mode;
        } else if (tier === 0) {
          const v0 = sharedV0(channels);
          if (v0 !== undefined) {
            execution = tryCompileSpringExecutionArtifactTupleUnchecked(mode._spring, v0, DEFAULT_TOLERANCE);
          }
        }
      }
      plan.push([el, group, rec, bound, delayMs, execution]);
    }
  }

  // 3. Aggregate создаётся только после успешной plan/read-фазы:
  // невалидный вызов не оставляет abandoned Promise и не меняет fail-fast precedence.
  const units: UnitControls[] = [];
  // Дубликат цели строит successor до cancel прежнего owner: синхронный
  // start→cancel не рисуется между кадрами, зато сбой конструктора сохраняет
  // текущего владельца этой записи вместо разрушения обоих прогонов.
  let protectedOwner: object | undefined;
  let mainBatch: SurfaceBatch | undefined;
  const total = plan.length;
  let done = 0;
  let natural = 0;
  let setupDone = false;
  let resolveFinished!: (value: void | PromiseLike<void>) => void;
  let ownedOptions: AnimateOptions | undefined = options;
  // Наружу виден один lifecycle, поэтому один aggregate Promise заменяет N
  // скрытых Unit-deferred и не превращает массовый start в GC-hot-path.
  const maybeComplete = (): void => {
    if (!setupDone || done !== total) return;
    setupDone = false; // та же защёлка гасит повторную terminal-отчётность
    // После последнего terminal report controls больше не владеют исполнителями.
    // Освобождение до callback не затрагивает successor из onComplete.
    units.length = 0;
    mainBatch = undefined;
    // Public controls остаются у caller, но terminal aggregate больше не
    // владеет компонентными callbacks/scheduler из configuration.
    const completedOptions = ownedOptions!;
    ownedOptions = undefined;
    // Thenable-adoption даёт промежуточную Promise job: уже поставленная
    // caller-микрозадача остаётся перед finished reactions.
    resolveFinished(ASYNC_FINISH);
    if (natural === total) {
      try { completedOptions.onComplete?.(); } catch (error) {
        reportHostError(error);
      }
    }
  };
  const report = (nat: boolean): void => {
    done++;
    if (nat) natural++;
    maybeComplete();
  };
  // Чистый compositor/reduced не создаёт main-state. WAAPI handoff и обычные
  // main slots одного aggregate делят kernel и исходный plan capacity.
  const getMainBatch = (): SurfaceBatch => {
    if (mainBatch !== undefined) return mainBatch;
    // Внешний getter является эффектом. Reflect.get сохраняет эту границу
    // и в minified artifact: pure_getters не вправе перенести её за reentry guard.
    const frame: AnimateOptions['requestFrame'] = Reflect.get(ownedOptions!, 'requestFrame');
    // Accessor может выполнить вложенный handoff того же aggregate: уже
    // опубликованный batch остаётся единственным владельцем его live slots.
    if (mainBatch !== undefined) return mainBatch;
    const batch = surfaceBatchFor(frame);
    // Accessor requestFrame может терминализировать aggregate. Его уже
    // отозванная configuration не получает новый scheduler root обратно.
    if (ownedOptions !== undefined) mainBatch = batch;
    return batch;
  };

  // 4. Фаза commit в исходном target-major порядке. Владелец берётся из
  //    record ЗДЕСЬ, а не сохраняется в плане: повтор цели в списке обязан
  //    прервать юнит, созданный предыдущей записью того же commit.
  try {
    for (const [el, group, rec, bound, delayMs, execution] of plan) {
      const previous = rec._owner;
      if (rec._transition) throw new MotionParamError('LM157');
      rec._transition = true;
      let unit: WaapiUnit | MainUnit | undefined;
      try {
        if (execution === 3) {
          if (previous) previous._supersede(() => writeSnap(el, group, bound));
          else writeSnap(el, group, bound);
          storeChannels(rec, bound);
          rec._transition = false;
          report(true);
          continue;
        }
        // Ветку исполнения выбираем один раз в plan-фазе.
        if (execution) {
          unit = new WaapiUnit({
            _el: el as WaapiTarget,
            _group: group,
            _record: rec,
            _numeric: bound._numeric,
            _transform: bound._transform,
            _spring: mode._spring,
            _delayMs: delayMs,
            _now: now,
            _setTimer: setTimer,
            _getBatch: getMainBatch,
            _onDone: report,
            _artifact: execution,
          });
        } else {
          unit = new MainUnit({
            _el: el,
            _group: group,
            _record: rec,
            _bound: bound,
            _mode: mode,
            _delayMs: delayMs,
            _batch: getMainBatch(),
            _onDone: report,
          });
        }
        previous?._supersede();
      } catch (error) {
        unit?._rollback();
        protectedOwner = previous;
        releaseTransition(rec, previous);
        throw error;
      }
      rec._owner = unit;
      rec._transition = false;
      units.push(unit);
      // Sync timer остаётся pending, пока не опубликованы все
      // owners: иначе duplicate target успевает записать target,
      // а следующий заранее связанный effect возвращает from.
    }
    // Вторая commit-фаза: host completion видит уже целый owner graph.
    // Юнит, вытесненный поздним duplicate, к этому моменту done.
    for (const unit of units) unit._commit?.();
  } catch (error) {
    // Host-commit не должен оставить ранее созданные циклы без
    // доступных controls. Отменяем новые юниты в обратном порядке;
    // исходное host-исключение остаётся причиной.
    for (let i = units.length - 1; i >= 0; i--) {
      if (units[i] === protectedOwner) continue;
      try { units[i]!.cancel(); } catch { /* best-effort cleanup остальных */ }
    }
    throw error;
  }
  // Commit успешен: только теперь публичный deferred может стать
  // достижимым. Бросок host-а во время commit не оставит abandoned Promise.
  const finished = new INTRINSIC_PROMISE<void>((resolve) => {
    resolveFinished = resolve;
  });
  setupDone = true;
  maybeComplete();

  // 5. Агрегированные контролы (пустой список целей → уже разрешённый no-op).
  const cancel = (): void => {
    for (const u of units) u.cancel();
  };
  return {
    finished,
    play(): void {
      for (const u of units) u.play();
    },
    pause(): void {
      for (const u of units) u.pause();
    },
    seek(tMs: number): void {
      for (const u of units) u.seek(tMs);
    },
    cancel,
    stop: cancel,
  };
}

/** Локальный query-host: Element, Document, ShadowRoot или структурный адаптер. */
export interface AnimateScopeRoot {
  querySelectorAll(selector: string): ArrayLike<unknown>;
}

/** Область учёта вызовов, не второй владелец анимируемых свойств. */
export interface AnimateScope {
  /** Строка выбирает потомков root; явные цели передаются обычному animate. */
  animate(target: AnimateTarget, props: AnimateProps, options?: AnimateOptions): AnimateControls;
  /** Отзывает область и отменяет её незавершённые вызовы без возврата старых стилей. */
  destroy(): void;
}

/**
 * Связывает локальные селекторы и cleanup с жизненным циклом компонента.
 * Запрос выполняется после проверки кадров; ошибки селектора остаются ошибками host.
 * После destroy поздние вызовы возвращают завершённый no-op, не читая входы.
 * Уничтожение в синхронном setup отменяет новый run сразу после получения controls;
 * уже совершённые синхронные эффекты не откатываются. Никакого покадрового слоя.
 */
/** @deprecated Для нового кода используйте scope из корневого @labpics/motion. */
export function createAnimateScope(root: AnimateScopeRoot): AnimateScope {
  if (typeof root?.querySelectorAll !== 'function') {
    throw new TypeError('scope: querySelectorAll() required');
  }
  let liveRoot: AnimateScopeRoot | undefined = root;
  const runs = new Set<AnimateControls>();
  let idle: AnimateControls | undefined;
  const scope = (): AnimateScopeRoot | undefined => liveRoot;
  const cancelRuns = (): void => {
    const errors: unknown[] = [];
    for (const controls of runs) {
      try { controls.cancel(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'scope cleanup');
  };
  return {
    animate(target, props, options): AnimateControls {
      if (!liveRoot) return idle ??= animate([], {});
      const controls = run(target, props, options, scope);
      // Query, options и host setup могут синхронно уничтожить компонент ещё
      // до того, как обычный animate вернул доступный handle.
      runs.add(controls);
      const release = (): void => { runs.delete(controls); };
      void controls.finished.then(release, release);
      if (!liveRoot) controls.cancel();
      return controls;
    },
    destroy(): void {
      if (!liveRoot) return;
      // Отзыв предшествует user/host cleanup: reentry не публикует новый run.
      liveRoot = undefined;
      // Вложенный cancel внутри host-транзакции может законно не сработать
      // из-за reservation юнита. Один финальный drain после текущего стека
      // снимает такую анимацию, включая handle, ещё не возвращённый setup-ом.
      // Это одна job на destroy, не второй кадровый цикл или retry-loop.
      void new INTRINSIC_PROMISE<void>((resolve) => resolve()).then(() => {
        try { cancelRuns(); } catch (error) {
          reportHostError(error);
        } finally { runs.clear(); }
      });
      cancelRuns();
    },
  };
}
