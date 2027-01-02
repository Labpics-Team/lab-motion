/**
 * Браузер проигрывает автономный участок пружины. При прерывании берём позу
 * и скорость из тех же точек кривой по Animation.currentTime без чтения DOM.
 * При непрерывном ведении жеста пересборка эффекта на каждом кадре дороже
 * прямого обновления. Компилируем только движение после отпускания.
 */

import { MotionParamError } from '../errors.js';
import { DEFAULT_SPRING } from '../internal/motion-defaults.js';
import { readSpringUnchecked } from '../internal/read-spring.js';
import { resolveSpring } from '../internal/resolve-spring.js';
import type { MotionResult, MotionSpring } from '../internal/types.js';
import {
  type SpringParams,
  validateSpringForFrameLoop,
} from '../spring.js';
import type { WaapiAnimatable } from '../waapi/index.js';
import { MotionValue, type RequestFrameFn } from '../motion-value.js';
import { failSpringCurveBudget, scratch, type SpringNode } from './segmenter.js';
import {
  DEFAULT_CACHE_CAPACITY,
  clearSpringLinearCache,
  createSpringLinearCacheState,
  type SpringLinearCache,
} from './cache.js';
import {
  compileSpringExecutionArtifactTupleUnchecked,
  type SpringExecutionArtifactTuple,
  DEFAULT_TOLERANCE,
  tryCompileSpringExecutionArtifactTupleUnchecked,
  validateTolerance,
} from './curve.js';
import {
  springKeyframes,
  springValue,
} from './execution.js';
import {
  animationLocalTimeOrFallback,
  sampleSerializedSpringIntoUnchecked,
  scaleSerializedVelocity,
} from './sample.js';
import {
  type CompositorTier,
  type CompositorTierCode,
  type MatchMediaLike,
  COMPOSITOR_TIERS,
  requiresExplicitSpringKeyframes,
  resolveCompositorTierCode,
  prefersReduced,
} from './detect.js';

export { type SpringNode } from './segmenter.js';
export { handoffToLive, type HandoffToLiveOptions } from './handoff.js';
export {
  type CompositorTier,
  resolveCompositorTier,
  supportsLinearEasing,
} from './detect.js';

// ─── Толерантность по умолчанию (перцептивный бюджет) ────────────────────────
//
// Толерантность = макс. отклонение реконструкции в ЕДИНИЦАХ ПРОГРЕССА [0..1].
// Дефолт выведен из субпиксельного бюджета (research «compass_395597»): при
// ~400 ppi / 30 см 1 px ≈ 0.73 угл.мин, порог обнаружения смещения ~0.2–0.5
// угл.мин. 1/400 прогресса при типичной амплитуде UI-перемещения 100 px = 0.25 px
// ≈ 0.18 угл.мин — комфортно ниже порога. Крупнее амплитуда → передайте
// tolerance меньше (ε_progress = ε_px / амплитуда_px).
export { DEFAULT_TOLERANCE } from './curve.js';

/** Порог вырожденного диапазона (деление на ~0 дало бы ±∞/NaN). */
const RANGE_EPSILON = 1e-10;

// ─── compileSpringLinear (общий кэш) ─────────────────────────────────────────

/** Опции компиляции пружины в linear(). */
export interface SpringLinearOptions {
  /** Нормализованная начальная скорость (0 = покой; ≠0 = ретаргет). По умолчанию 0. */
  readonly v0?: number;
  /** Макс. отклонение реконструкции в ед. прогресса. По умолчанию DEFAULT_TOLERANCE. */
  readonly tolerance?: number;
}

/**
 * Пружина → CSS linear()-строка с АДАПТИВНЫМ числом узлов (минимум под бюджет
 * ошибки), через общий bounded cache. Чистая, SSR-safe, детерминированная.
 *
 * @param spring    — response в мс и bounce либо масса, жёсткость и демпфирование.
 * @param options   — v0 (нормализ.), tolerance (ед. прогресса).
 */
export function compileSpringLinear(spring: MotionSpring, options?: SpringLinearOptions): string {
  return compileLinear(spring, options);
}

function compileLinear(
  input: MotionSpring, options?: SpringLinearOptions, cache?: SpringLinearCache<SpringExecutionArtifactTuple>,
): string {
  const spring = resolveSpring(input);
  const v0 = options?.v0 ?? 0;
  if (!Number.isFinite(v0)) throw new MotionParamError('LM008: finite v0');
  const tolerance = validateTolerance(options?.tolerance ?? DEFAULT_TOLERANCE);
  return compileSpringExecutionArtifactTupleUnchecked(spring, v0, tolerance, cache)[0];
}

// ─── createSpringLinearCache (изолированный слот-кэш) ────────────────────────

/** Изолированный компилятор пружин со своим bounded cache (для тестов/независимых зон). */
export interface SpringLinearCompiler {
  /** Компилирует (или достаёт из своего кэша) linear()-строку пружины. */
  compile(spring: MotionSpring, options?: SpringLinearOptions): string;
  /** Очищает кэш. */
  clear(): void;
  /** Число занятых слотов. */
  readonly size: number;
  /** Ёмкость (число слотов). */
  readonly capacity: number;
}

/** Создаёт изолированный кэш-компилятор пружин с заданной ёмкостью. */
export function createSpringLinearCache(capacity: number = DEFAULT_CACHE_CAPACITY): SpringLinearCompiler {
  const cache = createSpringLinearCacheState<SpringExecutionArtifactTuple>(capacity);
  return {
    compile(spring, options) {
      return compileLinear(spring, options, cache);
    },
    clear(): void {
      clearSpringLinearCache(cache);
    },
    get size(): number { return cache._map.size; },
    get capacity(): number { return cache._capacity; },
  };
}

// ─── compileSpringPlan (полный план для Element.animate) ─────────────────────

/** Аргументы Element.animate() + метаданные плана. */
export interface CompositorPlan {
  /** Два крайних кадра с CSS linear(); в WebKit — явные адаптивные кадры. */
  readonly keyframes: Record<string, string | number>[];
  /** CSS linear()-строка либо обычный linear для явных WebKit-кадров. */
  readonly easing: string;
  /** Длительность (миллисекунды; движок считает в секундах). */
  readonly duration: number;
  /** Всегда 1 (пружина не циклична). */
  readonly iterations: number;
  /** Fill (по умолчанию 'both': значение держится после finish). */
  readonly fill: 'none' | 'forwards' | 'backwards' | 'both';
  /** Composite-режим (независимые трансформы → 'add'). */
  readonly composite: 'replace' | 'add' | 'accumulate';
  /** Узлы (прогресс/процент) — для инспекции и байт-паритетных тестов. */
  readonly nodes: readonly SpringNode[];
}

/** Опции compileSpringPlan. */
export interface CompositorPlanOptions {
  readonly spring: MotionSpring;
  /** CSS-свойство (camelCase WAAPI, например 'opacity' или 'transform'). Непустое. */
  readonly property: string;
  /** Начальное значение (в единицах свойства). */
  readonly from: number;
  /** Конечное значение. */
  readonly to: number;
  /** Нормализованная начальная скорость. По умолчанию 0. */
  readonly v0?: number;
  /** Толерантность (ед. прогресса). По умолчанию DEFAULT_TOLERANCE. */
  readonly tolerance?: number;
  /** Макс. ошибка реконструкции в единицах numeric from/to до format. */
  readonly maxValueError?: number;
  /** Fill. По умолчанию 'both'. */
  readonly fill?: 'none' | 'forwards' | 'backwards' | 'both';
  /** Composite. По умолчанию 'replace'. */
  readonly composite?: 'replace' | 'add' | 'accumulate';
  /** Форматтер значения (единицы/шаблоны). По умолчанию число как есть. */
  readonly format?: (v: number) => string | number;
}

export function validateFinite(value: number): number {
  if (!Number.isFinite(value)) throw new MotionParamError('LM009: finite value');
  return value;
}

function validateProperty(property: string): string {
  if (typeof property !== 'string' || !property) throw new MotionParamError('LM010: property required');
  if (/^(offset|easing|composite)$/.test(property)) throw new MotionParamError('LM011: reserved WAAPI property');
  return property;
}

/**
 * Пружина + from/to/property → исполнимый план Element.animate(): два крайних
 * кадра с CSS linear() либо явные адаптивные кадры для WebKit. SSR-safe:
 * capability-проба не обращается к DOM и fail-closed вне браузера.
 */
export function compileSpringPlan(options: CompositorPlanOptions): CompositorPlan {
  return compilePlan(options, options.maxValueError);
}

/** @internal Дотягиваем точность в единицах свойства только для одиночного плана. */
export function compilePlan(options: CompositorPlanOptions, maxValueError?: number): CompositorPlan {
  const spring = resolveSpring(options.spring);
  const property = validateProperty(options.property);
  const from = validateFinite(options.from);
  const to = validateFinite(options.to);
  const v0 = validateFinite(options.v0 ?? 0);
  let tolerance = validateTolerance(options.tolerance ?? DEFAULT_TOLERANCE);
  if (maxValueError !== undefined) {
    if (!Number.isFinite(maxValueError) || maxValueError <= 0) throw new MotionParamError('LM172: maxValueError > 0');
    tolerance = Math.min(tolerance, maxValueError / Math.abs(to - from));
  }

  const { fill, composite, format } = options;
  const artifact = compileSpringExecutionArtifactTupleUnchecked(spring, v0, tolerance);
  const samples = artifact[1];
  const explicit = requiresExplicitSpringKeyframes();
  const keyframes = springKeyframes(property, from, to, format, samples, explicit);
  const nodes: SpringNode[] = [];
  for (let i = 0; i < samples.length; i += 2)
    nodes.push({ percent: samples[i]!, progress: samples[i + 1]! });
  return {
    keyframes,
    ...springTiming(artifact, explicit, fill, composite),
    nodes,
  };
}

function springTiming(artifact: SpringExecutionArtifactTuple, explicit: boolean,
  fill?: CompositorPlan['fill'], composite?: CompositorPlan['composite'],
): Omit<CompositorPlan, 'keyframes' | 'nodes'> & { delay?: number } {
  return { duration: artifact[2], easing: explicit ? 'linear' : artifact[0], iterations: 1,
    fill: fill ?? 'both', composite: composite ?? 'replace' };
}

// ─── readCompositorSpring (O(1) аналитический reference/diagnostics) ─────────

/** Опции аналитического чтения. */
export interface ReadSpringOptions {
  /** Начальное значение (единицы). По умолчанию 0. */
  readonly from?: number;
  /** Целевое значение. По умолчанию 1. */
  readonly to?: number;
  /** Нормализованная начальная скорость. По умолчанию 0. */
  readonly v0?: number;
  /** Время (секунды) от старта прогона. ≥ 0. */
  readonly t: number;
}

/**
 * O(1) замкнутая форма: (value, velocity) пружины в произвольный момент t —
 * механизм ретаргета с сохранением скорости. НЕ читает DOM (в этом преимущество
 * перед compositor-путём Motion: getComputedStyle форсил бы синхронный recalc).
 * Value в абсолютных единицах [from..to], velocity — units/s. Финитность гарантирована.
 */
export function readCompositorSpring(
  input: MotionSpring,
  options: ReadSpringOptions,
  out?: { value: number; velocity: number },
): { value: number; velocity: number } {
  const spring = resolveSpring(input);
  const from = validateFinite(options.from ?? 0);
  const to = validateFinite(options.to ?? 1);
  const v0 = validateFinite(options.v0 ?? 0);
  const t = options.t;
  if (!Number.isFinite(t)) throw new MotionParamError('LM012: finite time');
  return readSpringUnchecked(spring, from, to, v0, t, out);
}

// ─── supportsCompositor (capability detection, SSR-safe) ─────────────────────

/**
 * Пригодна ли цель/среда для compositor-пути: WAAPI + исполнимая форма кривой.
 * WebKit использует явные кадры без многостопового linear(); остальные движки —
 * CSS linear(). SSR-safe: среда читается только внутри вызова, без цели
 * проверяется Element.prototype.animate. Оба решения мемоизированы в detect.ts.
 */
export function supportsCompositor(target?: unknown): boolean {
  if (target === undefined && typeof Element !== 'undefined') target = Element.prototype;
  return resolveCompositorTierCode(target, undefined) === 0;
}

// ─── CompositorSpring (контроллер: ретаргет + байт-паритетный fallback) ──────

/**
 * Инжектируемый таймер отложенного старта для FALLBACK-пути. Контракт:
 * (cb, ms) → cancel-функция (идемпотентна). По умолчанию setTimeout/clearTimeout.
 * Возврат cancel-функции (а не handle) — чтобы seam не завязывался на clearTimeout
 * конкретной среды (тот же принцип, что RequestFrameFn: платформа за seam'ом).
 */
export type SetTimerFn = (cb: () => void, ms: number) => () => void;

/** Опции контроллера CompositorSpring. */
export interface CompositorSpringOptions {
  readonly spring: MotionSpring;
  /** CSS-свойство. Непустое. */
  readonly property: string;
  /** Начальное значение. */
  readonly from: number;
  /** Целевое значение. */
  readonly to: number;
  /**
   * Цель WAAPI (duck-typed Element с .animate()). Нет/без .animate → fallback на
   * main-thread драйвер (MotionValue).
   */
  readonly target?: WaapiAnimatable | undefined;
  /**
   * Писатель значения для FALLBACK-пути (вызывается на каждый кадр
   * main-thread-драйвера). На compositor-пути НЕ вызывается (значение пишет
   * браузер — в этом суть нулевой работы main-потока). Формат — как в keyframes.
   */
  readonly apply?: ((value: string | number) => void) | undefined;
  readonly tolerance?: number | undefined;
  readonly fill?: 'none' | 'forwards' | 'backwards' | 'both' | undefined;
  readonly composite?: 'replace' | 'add' | 'accumulate' | undefined;
  readonly format?: ((v: number) => string | number) | undefined;
  /** Часы (мс) для замера elapsed ретаргета. По умолчанию performance.now/Date.now. */
  readonly now?: (() => number) | undefined;
  /** Инжектируемый requestFrame для fallback-драйвера. */
  readonly requestFrame?: RequestFrameFn | undefined;
  /**
   * Задержка старта (мс, >= 0). По умолчанию 0. На COMPOSITOR-пути — нативный
   * WAAPI-delay (браузер планирует старт off-main-thread, ноль работы main-потока
   * в окне задержки); на FALLBACK-пути — отложенный первый setTarget через
   * setTimer-seam. Применяется ТОЛЬКО к первичному start(); retarget/handoff —
   * события «сейчас» (delay НЕ переигрывается). Основа composited stagger.
   * В тире 'reduced' игнорируется: reduce перекрывает и каскад (снап сразу).
   */
  readonly delay?: number | undefined;
  /**
   * Таймер задержки старта в fallback и ожидания у целей без Animation.finished.
   * По умолчанию setTimeout/clearTimeout. Браузер использует нативные delay и finished.
   */
  readonly setTimer?: SetTimerFn | undefined;
  /**
   * Инжектируемый matchMedia (window.matchMedia.bind(window)). При
   * prefers-reduced-motion: reduce контроллер выбирает тир 'reduced' —
   * мгновенный снап к цели вместо анимации (та же политика доступности, что у
   * drive/keyframes/presets: единый снап во всём пакете, без дрифта). Детекция
   * один раз в конструкторе; смена системного предпочтения в полёте не
   * подхватывается (согласовано с drive — проверка на границе входа).
   */
  readonly matchMedia?: MatchMediaLike | undefined;
}

type CompositorAnimation = {
  cancel?: () => void;
  currentTime?: number | null;
  timeline?: { readonly currentTime: number | null } | null;
  startTime?: number | null;
  readonly playState?: AnimationPlayState;
  readonly finished?: PromiseLike<unknown>;
};

/** WAAPI effect и fallback timer взаимоисключающи и делят один owner-слот. */
type HostOwner = CompositorAnimation | (() => void) | null | undefined;

/**
 * Контроллер пружины к значению для АВТОНОМНЫХ переходов и RELEASE-фазы,
 * автоматически выбирающий путь (fire-and-forget one-shot, НЕ per-frame цикл):
 *
 *  • COMPOSITOR (WAAPI + CSS linear()): компилирует план и коммитит в Element.animate().
 *    Steady-state — ноль работы main-потока. retarget() — РЕДКОЕ ONE-SHOT событие:
 *    читает (value, velocity) из serialized stops по `Animation.currentTime`
 *    (без style/layout), отменяет Animation и эмитит новую кривую с этой скоростью.
 *
 *  • ЖИВОЙ rAF (тиры waapi-no-linear / raf / ssr): main-thread драйвер MotionValue,
 *    чей setTarget() уже делает smooth-pickup (перенос скорости). Значения — в apply().
 *
 *  • СНАП (тир reduced, prefers-reduced-motion): мгновенно эмитит финальное значение,
 *    без анимации — единая снап-политика доступности пакета (см. matchMedia-опцию).
 *
 * ПУТЬ ВЫБИРАЕТСЯ ОДИН РАЗ в конструкторе (resolveCompositorTier, detect.ts) —
 * fallback-матрица из 5 тиров; фактический тир виден как `.tier` (телеметрия),
 * `.mode` ('compositor' | 'fallback') сохранён для обратной совместимости.
 * См. «Как браузер выполняет движение» в docs/compositor.md.
 *
 * ГРАНИЦЫ (red-team 2026-07-08): НЕ вызывать retarget() каждый кадр
 * (gesture-follow) — это АНТИПАТТЕРН (cancel+re-emit на кадр). Follow-фаза жестов
 * живёт на MAIN-потоке (drive/MotionValue). Здесь retarget — дискретное событие
 * (смена цели, прерывание перехода), стоящее ~один commit-кадр хендоффа.
 *
 * ГРАНИЦА НЕПРЕРЫВНОСТИ: в effect-space numeric/affine-канала при активном
 * default fill:'both' новый прогон точно продолжает piecewise position и правый
 * slope (на kink производная неоднозначна, выбран правый сегмент). Это не
 * обещание rendered-pixel C¹ для clamping, non-affine format, composite с
 * меняющимся underlying или fill вне active interval. SSR-safe: конструктор не
 * трогает DOM/часы; native time читается только при прерывании.
 */
export class CompositorSpring {
  declare private _spring: SpringParams;
  declare private readonly _property: string;
  declare private readonly _tolerance: number;
  declare private readonly _fill: CompositorSpringOptions['fill'];
  declare private readonly _composite: CompositorSpringOptions['composite'];
  declare private _format: ((v: number) => string | number) | undefined;
  declare private _target: WaapiAnimatable | undefined;
  /** @internal */
  declare protected _apply: ((value: string | number) => void) | undefined;
  /** @internal Часы — lifetime-capability: destroy снимает её до любого host cleanup. */
  declare protected _now: (() => number) | undefined;
  declare private _requestFrame: RequestFrameFn | undefined;
  declare private readonly _delay: number;
  declare private _setTimer: SetTimerFn | undefined;
  /** @internal */
  declare protected readonly _tier: CompositorTierCode;

  /** @internal */
  declare protected _from: number;
  /** @internal */
  declare protected _to: number;
  // Запущенный диапазон сохраняется даже после finished: часы могут перемотать назад.
  declare private _origin: number;
  private _v0Norm = 0;
  declare private _startTime: number;
  /** Задержка ТЕКУЩЕГО прогона (мс): _delay на первичном start, 0 на retarget/handoff. */
  declare private _startDelay: number;
  /** @internal Единственный host-owner; null резервирует незавершённый setTimer. */
  declare protected _host: HostOwner;
  /** @internal */
  declare protected _completion?: Promise<MotionResult> | null;
  /** @internal */
  declare protected _linked?: Promise<MotionResult>;
  declare private _resolve?: (result: MotionResult | PromiseLike<MotionResult>) => void;
  /** Один artifact — SSOT samples и duration текущего compositor-owner. */
  declare private _artifact: SpringExecutionArtifactTuple | undefined;
  /** @internal */
  declare protected _mv: MotionValue | undefined;
  /** @internal Монотонный identity-token текущего owner/continuation. */
  protected _epoch = 0;
  /** @internal Host cleanup блокирует мутации, пока current-owner continuation не выдаст capability. */
  declare protected _cleaning?: true;

  /** @internal После destroy и внутри очистки недоверенного эффекта ввод закрыт. */
  protected _blocked(): boolean { return !this._now || !!this._cleaning; }

  /** @internal Запись кадра нужна только при ручном вводе и на живом пути. */
  protected _onLiveFrame(v: number): boolean {
    this._from = v;
    if (!this._apply) return false;
    const epoch = this._epoch;
    const value = this._format!(v);
    if (this._epoch !== epoch) return false;
    this._apply(value);
    return true;
  }

  constructor(opts: CompositorSpringOptions) {
    this._spring = resolveSpring(opts.spring);
    this._property = validateProperty(opts.property);
    this._from = validateFinite(opts.from);
    this._to = validateFinite(opts.to);
    this._tolerance = validateTolerance(opts.tolerance ?? DEFAULT_TOLERANCE);
    const delay = opts.delay ?? 0;
    if (!Number.isFinite(delay) || delay < 0) throw new MotionParamError('LM013: delay >= 0 ms');

    this._fill = opts.fill;
    this._composite = opts.composite;
    this._format = opts.format ?? Number;
    this._apply = opts.apply;
    this._requestFrame = opts.requestFrame;
    this._delay = delay;
    this._setTimer = opts.setTimer ?? defaultSetTimer;
    this._now = opts.now ?? defaultNow;
    // Детекция тира — единственное обращение к среде в конструкторе (SSR-safe),
    // один раз. matchMedia (reduce) имеет высший precedence над WAAPI/linear().
    this._tier = prefersReduced(opts.matchMedia) ? 3 :
      resolveCompositorTierCode(this._target = opts.target, this._requestFrame);
  }

  /**
   * Диагностический тир пути деградации (для тестов/телеметрии). Один из
   * 'compositor' | 'waapi-no-linear' | 'raf' | 'reduced' | 'ssr'. Стабилен на
   * весь жизненный цикл контроллера (детекция один раз в конструкторе).
   */
  get tier(): CompositorTier {
    return COMPOSITOR_TIERS[this._tier]!;
  }

  /**
   * Путь исполнения (обратная совместимость). 'compositor' только для одноимённого
   * тира; все прочие тиры (включая reduced/ssr) → 'fallback' (не compositor-поток).
   */
  get mode(): 'compositor' | 'fallback' {
    return this._usesCompositor() ? 'compositor' : 'fallback';
  }

  /** Последнее известное значение контроллера (всегда конечно). */
  get value(): number {
    return this._from;
  }

  /** Завершение текущей цели. При отмене или замене результат — stopped. */
  get finished(): Promise<MotionResult> {
    const done = this._completion;
    const host = this._host;
    // После handoffToLive цель можно сменить напрямую через возвращённый MotionValue.
    if (this._mv && host === undefined) {
      const current = this._mv.finished;
      if (current !== this._linked) return current;
    }
    if (done) return done;
    if (host === undefined) {
      return this._completion = Promise.resolve({ status: done === null ? 'stopped' : 'finished' });
    }
    // Публикуем ожидание до чтения host.finished: getter может сменить цель.
    const pending = this._completion = new Promise<MotionResult>(resolve => { this._resolve = resolve; });
    if (host && typeof host !== 'function') {
      const resolve = this._resolve!;
      const finish = () => {
        if (this._resolve !== resolve) return;
        this._resolve = undefined;
        this._from = this._to;
        this._v0Norm = 0;
        resolve({ status: 'finished' });
      };
      const stopped = () => resolve({ status: 'stopped' });
      const end = this._startDelay + this._artifact![2];
      let completion: CompositorAnimation['finished'];
      try { completion = host.finished; }
      catch (error) { stopped(); throw error; }
      if (completion) void Promise.resolve(completion).then(finish, stopped);
      else {
        // У упрощённой цели таймер лишь будит: остановленные часы не означают конец.
        let clear: (() => void) | undefined;
        const check = () => {
          if (this._resolve !== resolve) return;
          const elapsed = animationLocalTimeOrFallback(host, this._now!() - this._startTime) ?? 0;
          if (this._resolve !== resolve) return;
          if (elapsed >= end) return finish();
          clear = undefined;
          clear = this._setTimer!(() => clear ? check() : stopped(), Math.min(2147483647, Math.ceil(end - elapsed)));
        };
        check();
        pending.then(() => this._cancelHost(clear));
      }
    }
    return pending;
  }

  cancel(): void { this.stop(); }

  /**
   * Запускает анимацию from → to (с учётом стартовой задержки delay, если
   * задана). В тире 'reduced' — мгновенный снап к to; delay ИГНОРИРУЕТСЯ:
   * stagger-хореография (каскад отложенных снапов) — тоже движение, а политика
   * reduce перекрывает всё (единый снап во всём пакете, ноль дрифта).
   */
  start(): void {
    if (this._blocked()) return;
    const generation = ++this._epoch;
    if (this._usesCompositor() && this._tryNative(this._from, this._to, this._v0Norm, generation, this._delay)) return;

    const mv = this._fallback(generation, this._to, this._delay);
    if (!mv || !this._delay) return;
    // Резервируем слот до внешнего вызова; устаревший результат освобождаем отдельно.
    this._host = null;
    try {
      const host = this._setTimer!(() => {
        if (this._epoch === generation) {
          this._host = undefined;
          this._epoch++;
          const resolve = this._resolve;
          try { mv.setTarget(this._to); }
          finally {
            // Смена цели внутри requestFrame уже остановила прежнее ожидание.
            if (resolve && this._resolve === resolve) {
              this._resolve = undefined;
              resolve(this._linked = mv.finished);
            }
          }
        }
      }, this._delay);
      if (this._epoch === generation) this._host = host;
      else if (this._host !== host) this._cancelHost(host);
    } finally {
      // При отказе таймера освобождаем только резерв этого запуска.
      if (this._host === null) {
        this._releaseHost(true);
        this._epoch++;
      }
    }
  }

  /**
   * ONE-SHOT перенацеливание с сохранением effect-space правого slope. Для
   * ДИСКРЕТНЫХ событий (смена цели, прерывание перехода) — НЕ для покадрового
   * gesture-follow (антипаттерн, см. класс). На compositor-пути — O(log K)
   * snapshot (value, velocity) + cancel + пере-эмиссия (стоимость ~один
   * commit-кадр хендоффа); на fallback — MotionValue.setTarget.
   */
  retarget(newTarget: number): void {
    this._retarget(newTarget);
  }

  private _retarget(newTarget: number, mv?: MotionValue): void {
    if (this._blocked()) return;
    validateFinite(newTarget);
    const generation = ++this._epoch;

    if (this._tier === 3) {
      // reduce активен: снап к новой цели, без анимации.
      this._resetCompletion();
      this._to = newTarget;
      // Тот же live-owner теряет старую траекторию до публикации reduced-снапа.
      const live = this._mv;
      live?.snapTo(newTarget);
      // Выданный loan мог быть самостоятельно уничтожен. Старый snapshot не
      // разрешает потерять новую цель; callback нового intent имеет приоритет.
      if (!live || (this._epoch === generation && this._from !== newTarget)) this._onLiveFrame(newTarget);
      return;
    }

    if (!this._usesCompositor(mv)) {
      this._fallback(generation, newTarget);
      return;
    }

    // Compositor-путь.
    if (!this._host && !mv) {
      // Ещё не в полёте — просто задаём цель и стартуем свежий прогон.
      this._to = newTarget;
      this.start();
      return;
    }

    // В полёте: читаем фактическое effect-состояние в момент прерывания (без layout).
    const read = mv ?? this._snapshot(generation);
    if (!read) return;
    this._retargetFrom(read.value, read.velocity, newTarget, generation, mv);
  }

  /** @internal Продолжение из уже захваченного состояния того же owner. */
  protected _retargetFrom(
    from: number, velocity: number, newTarget: number, generation: number, mv?: MotionValue, time?: number,
  ): void {
    const range = newTarget - from;
    const v0Norm = Math.abs(range) > RANGE_EPSILON
      ? velocity / range
      : velocity === 0
        ? 0
        : Infinity; // normalized curve cannot represent absolute impulse at zero range
    if (this._tryNative(from, newTarget, v0Norm, generation)) return;
    if (mv) this.retarget(newTarget);
    else this._startLive(from, velocity, newTarget, generation, time);
  }

  /**
   * ХЕНДОФФ compositor→live: снимает текущее (value, velocity) из execution stops
   * по native currentTime (без чтения style/layout), отменяет compositor-
   * Animation и продолжает движение ЖИВОЙ rAF-пружиной (MotionValue),
   * рождённой в этой effect-точке — position и выбранный правый slope непрерывны.
   * в follow-фазу жеста (будущая траектория стала интерактивной).
   *
   * newTarget — цель live-пружины: не задан → продолжаем к текущему `to` (хвост
   * воспроизводится точно); задан → сразу едем к новой цели с сохранённой
   * скоростью. Возвращает MotionValue: ПОСЛЕ хендоффа значением управляет
   * вызывающий (setTarget/stop/destroy у него), контроллер отдал владение.
   * stop()/destroy() контроллера всё же остановят/освободят и этот MotionValue
   * (страховка от утечки). SSR-safe: fallback-путь уже живой — вернёт свой mv.
   */
  handoffToLive(newTarget?: number): MotionValue {
    if (newTarget !== undefined) validateFinite(newTarget);

    // После destroy() контроллер мёртв: НЕ поднимаем новую live-петлю (иначе
    // зомби-rAF на уничтоженном элементе — утечка). Возвращаем инертное значение
    // (сконструировано и сразу destroy'нуто → цикл не стартует), сохраняя контракт
    // «всегда возвращает MotionValue». Зеркалит destroyed-инвариант start/retarget.
    if (this._blocked()) {
      return this._inertValue();
    }
    const generation = ++this._epoch;

    const target = newTarget ?? this._to;
    if (this._tier === 3) return this._startLive(target, 0, target, generation);
    if (!this._usesCompositor()) {
      return this._fallback(generation, newTarget) ?? this._inertValue();
    }

    // Compositor-путь: снимок фактически исполняемой effect-кривой.
    if (!this._host) return this._startLive(this._from, 0, target, generation);
    const read = this._snapshot(generation);
    return read ? this._startLive(read.value, read.velocity, target, generation) : this._inertValue();
  }

  /**
   * Завершает live/follow-фазу автономным переходом к цели. Пара value/velocity
   * читается у уже выданного MotionValue; consumer не переносит скорость вручную.
   * Native successor принимает поверхность до terminal-уборки live donor.
   * После commit старый MotionValue инертен, а destroy контроллера остаётся
   * единственной границей lifetime. При неподдержанном native-пути продолжает
   * тот же live-owner; mode показывает фактическое представление.
   */
  handoffToCompositor(newTarget: number = this._to): void {
    this._retarget(newTarget, this._mv);
  }

  /**
   * Останавливает прогон (без разрушения контроллера). Позиция прерывания
   * compositor-эффекта НЕ фиксируется: cancel снимает effect, повторный
   * start()/retarget() запускает контроллер заново от последнего известного
   * значения. Пауза с сохранением позы — контракт handoffToLive(), не stop().
   */
  stop(): void {
    if (this._blocked()) return;
    this._epoch++;
    // Сначала инвалидируем уже выданные кадры, затем зовём недоверенный host cleanup.
    this._mv?.stop();
    this._releaseHost(true);
  }

  /** Полностью останавливает и освобождает ресурсы. */
  destroy(): void {
    if (!this._now) return;
    // Инертный handoff не читает пользовательские параметры и не удерживает их метаданные.
    this._spring = DEFAULT_SPRING;
    // Permanent terminal и retention-разрыв публикуются до недоверенного cleanup.
    this._epoch++;
    this._artifact = this._format = this._setTimer = this._now =
      this._target = this._requestFrame = this._apply = undefined;
    this._commitOwner();
    this._releaseHost(true);
  }

  // ─── Приватное ──────────────────────────────────────────────────────────────

  private _usesCompositor(returningLive?: MotionValue): boolean {
    return this._tier === 0 && this._mv === returningLive;
  }

  private _inertValue(): MotionValue {
    const value = new MotionValue({ initial: this._from, spring: this._spring });
    value.destroy();
    return value;
  }

  /** На cleanup-стеке только continuation текущего owner получает право мутации. */
  private _resume<A, R>(run: (arg: A) => R, arg: A): R {
    if (!this._cleaning) return run(arg);
    this._cleaning = undefined;
    try {
      return run(arg);
    } finally {
      this._cleaning = true;
    }
  }

  private _resetCompletion(stopped?: boolean): void {
    this._resolve?.({ status: 'stopped' });
    this._resolve = undefined;
    this._linked = stopped && this._host !== undefined ? this._mv?.finished : undefined;
    this._completion = stopped ? null : undefined;
  }

  /** @internal Слот снимается до первого недоверенного host-вызова. */
  protected _releaseHost(stopped?: boolean): void {
    this._resetCompletion(stopped);
    const host = this._host;
    this._host = undefined;
    this._cancelHost(host);
  }

  /** Cleanup не меняет identity-token: stale A не может подавить continuation B. */
  private _cancelHost(host: HostOwner): void {
    if (!host) return;
    this._cleaning = true;
    try {
      if (typeof host === 'function') host();
      else host.cancel?.();
    } catch {
      // Логический owner уже снят.
    }
    // Нетерминальные callers входят только из mutation-capability; destroy уже снял _now.
    this._cleaning = undefined;
  }

  /** @internal Фактический piecewise-снимок без style/layout-read. */
  protected _snapshot(generation: number): { value: number; velocity: number } | undefined {
    const now = this._now!();
    if (this._epoch !== generation) return undefined;
    const currentTime = animationLocalTimeOrFallback(
      this._host as CompositorAnimation,
      now - this._startTime,
    );
    if (this._epoch !== generation) return undefined;
    const sample = sampleSerializedSpringIntoUnchecked(
      this._artifact![1],
      this._artifact![2],
      currentTime ?? -1,
      this._startDelay,
      scratch,
    );
    sample.value = springValue(sample.value, this._origin, this._to);
    // Pending local-time ещё не исполняет serialized slope: сохраняем prior
    // handoff вместо потери скорости при немедленном новом вводе.
    sample.velocity = scaleSerializedVelocity(currentTime === null ? this._v0Norm : sample.velocity, this._origin, this._to);
    return sample;
  }

  private _current(generation: number, revision?: number): boolean {
    return this._epoch === generation && this._mv?._epoch === revision;
  }

  /** Только отказ компиляции разрешает живой путь. При новом вводе уже работает другая цель. */
  private _tryNative(
    from: number,
    to: number,
    v0Norm: number,
    generation: number,
    delayMs = 0,
  ): boolean {
    const revision = this._mv?._epoch;
    validateSpringForFrameLoop(this._spring);
    const artifact = this._tier === 0 &&
      tryCompileSpringExecutionArtifactTupleUnchecked(this._spring, v0Norm, this._tolerance);
    if (!this._current(generation, revision)) return true;
    if (!artifact) {
      if (!this._apply && !this._mv) failSpringCurveBudget();
      return false;
    }
    const explicit = requiresExplicitSpringKeyframes();
    const frames = springKeyframes(this._property, from, to, this._format, artifact[1], explicit);
    if (!this._current(generation, revision)) return true;
    const now = this._now!();
    if (!this._current(generation, revision)) return true;
    const donor = this._host;
    const timing = springTiming(artifact, explicit, this._fill, this._composite);
    // Только первичный старт несёт задержку. Перехват начинает движение сразу.
    if (delayMs) timing.delay = delayMs;
    const host = this._target!.animate(frames, timing) as CompositorAnimation ?? {};
    // У документа в iframe собственная шкала. Не ждём следующего кадра play().
    try {
      const time = host.timeline?.currentTime;
      if (Number.isFinite(time) && host.playState !== 'paused' && this._current(generation, revision)) host.startTime = time;
      if (!this._current(generation, revision)) return true;
      this._host = host;
    } finally {
      // Тот же host может уже исполнять новую цель.
      if (this._host !== host) this._cancelHost(host);
    }
    this._resetCompletion();
    this._from = this._origin = from;
    this._to = to;
    this._v0Norm = v0Norm;
    this._startDelay = delayMs;
    this._startTime = now;
    this._artifact = artifact;
    // До cleanup прежнего host отзываются input и live capability,
    // включая уже выданный кадр, доставленный из cleanup timer-owner.
    this._commitOwner();
    if (donor !== host) this._cancelHost(donor);
    return true;
  }

  /** @internal Без цели создаёт пассивный fallback: delay не запускает движение заранее. */
  protected _startLive(value: number, velocity: number, target: number | undefined, generation: number, time?: number): MotionValue {
    const previous = this._from;
    const requestFrame = this._requestFrame;
    const mv = new MotionValue({
      initial: value,
      initialVelocity: velocity,
      spring: this._spring,
      clamp: false,
      // Capability охватывает весь tick: scheduler IO, все listeners и reschedule.
      requestFrame: requestFrame && Object.assign(
        (callback: Parameters<RequestFrameFn>[0]) => this._resume(requestFrame, ts => this._resume(callback, ts)),
        { now: () => requestFrame.now?.() },
      ),
    });
    try {
      mv.onChange(v => this._onLiveFrame(v));
    } catch (error) {
      if (this._epoch === generation) this._from = previous;
      mv.destroy();
      throw error;
    }
    if (this._epoch === generation && target !== undefined) this._releaseHost();
    if (this._epoch !== generation) mv.destroy();
    else {
      this._commitOwner();
      this._mv = mv;
      if (target !== undefined) mv.setTarget(this._to = target, time);
    }
    return mv;
  }

  /** Перехват и смена цели снимают отложенный запуск, start сохраняет его. */
  private _fallback(generation: number, target?: number, delay = 0): MotionValue | undefined {
    if (this._host !== undefined) target ??= this._to;
    this._releaseHost();
    if (this._epoch !== generation) return;
    if (this._tier === 3) {
      this._onLiveFrame(this._to);
      return;
    }
    const mv = this._mv ?? this._startLive(this._from, 0, undefined, generation);
    if (this._epoch !== generation) return;
    if (!delay && target !== undefined) mv.setTarget(this._to = target);
    return mv;
  }

  /** @internal Отзывает прежнее исполнение до публикации нового live-owner или host cleanup. */
  protected _commitOwner(): void {
    const mv = this._mv;
    this._mv = undefined;
    mv?.destroy();
  }
}

/** Часы по умолчанию: performance.now при наличии, иначе Date.now (SSR-safe). */
function defaultNow(): number {
  try {
    return performance.now();
  } catch {
    return Date.now();
  }
}

/** Таймер по умолчанию: setTimeout → cancel через clearTimeout (SSR-safe). */
function defaultSetTimer(cb: () => void, ms: number): () => void {
  const h = setTimeout(cb, ms);
  return () => clearTimeout(h);
}
