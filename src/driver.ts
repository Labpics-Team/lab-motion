import { MotionParamError } from './errors.js';
import { CONVERGENCE_THRESHOLD, FIXED_DT_S, MAX_FRAMES } from './internal/constants.js';
import { prefersReducedMotion, type MatchMediaLike } from './internal/media-query.js';
import { defaultRequestFrame } from './internal/request-frame.js';
import { springSettings } from './internal/resolve-spring.js';
import { finite, releaseTime } from './internal/spring-loop.js';
import type { RequestFrameFn } from './motion-value.js';
import type { MotionSpring } from './internal/types.js';
import { springUnchecked, validateSpringForFrameLoop } from './spring.js';

/** Опции для createDriver(). */
export interface DriverOptions {
  /** Начальное значение анимации. Должно быть конечным. */
  readonly from: number;
  /** Конечное значение анимации. Должно быть конечным. */
  readonly to: number;
  /** response в мс и bounce либо mass, stiffness, damping. */
  readonly spring: MotionSpring;
  /** Вызывается на каждом шаге. При reduced motion сразу получает конечное значение. */
  readonly onStep: (value: number) => void;
  /** В браузере передайте window.matchMedia.bind(window). */
  readonly matchMedia?: MatchMediaLike | undefined;
  /** Время в мс. Возврат 0 передаёт дальнейшее движение таймеру. */
  readonly requestFrame?: RequestFrameFn | undefined;
  /** Единицы time и seek(). По умолчанию секунды. Часы requestFrame всегда в мс. */
  readonly timeUnit?: 's' | 'ms' | undefined;
  /** Множитель скорости: 1 — обычная, −1 — назад, 0 — удержание. */
  readonly initialTimeScale?: number | undefined;
  /** Ограничить движение отрезком от from до to. При bounce > 0 отскок виден по умолчанию. */
  readonly clamp?: boolean | undefined;
}

/** await controls ждёт остановки или достижения цели и отклоняется при ошибке requestFrame или onStep. */
export interface AnimationControls {
  /** Виртуальное время в единицах timeUnit. По умолчанию секунды. */
  readonly time: number;
  /** Множитель скорости. NaN не меняет текущее значение. */
  timeScale: number;
  /** Доля пути в диапазоне от 0 до 1. */
  readonly progress: number;
  /** Скорость пружины до ограничения позиции, в единицах значения за секунду. После остановки 0. */
  readonly velocity: number;
  play(): void;
  pause(): void;
  reverse(): void;
  /** Перемотать на время t в единицах timeUnit. +Infinity завершает движение. */
  seek(t: number): void;
  /** Применить конечное значение и завершить. */
  complete(): void;
  /** Остановить на текущем значении. */
  cancel(): void;
  /** То же, что cancel(). */
  stop(): void;
  then<TResult1 = void, TResult2 = never>(
    onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null | undefined,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null | undefined,
  ): Promise<TResult1 | TResult2>;
}

/** Начинает движение сразу. Для ручной перемотки вызовите pause() до первого кадра. */
export function createDriver(opts: DriverOptions): AnimationControls {
  const { from, to, spring: input, onStep, requestFrame = defaultRequestFrame, initialTimeScale = 1 } = opts;
  if (!Number.isFinite(from)) throw new MotionParamError('LM026: finite from required');
  if (!Number.isFinite(to)) throw new MotionParamError('LM027: finite to required');
  const [spring, defaultClamp] = springSettings(input);
  validateSpringForFrameLoop(spring);
  const bounded = opts.clamp ?? defaultClamp;
  const range = to - from;
  const { timeUnit = 's' } = opts;
  if (timeUnit !== 'ms' && timeUnit !== 's') throw new MotionParamError('LM185: timeUnit must be ms or s');
  const units = timeUnit === 'ms' ? 1000 : 1;
  let time = 0, scale = Number.isNaN(initialTimeScale) ? 1 : initialTimeScale;
  let last: number | undefined, delivering: number | undefined;
  let paused = false, pending = false, timer = false, finished = false;
  let frames = 0, forward = 0;
  let resolve!: () => void, reject!: (error: unknown) => void;
  const done = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });

  // Значение, progress и скорость всегда относятся к одному и тому же кадру.
  let position = from, progress = 0, velocity = 0;
  function sample(): boolean {
    let point;
    try { point = springUnchecked(spring, time / units); }
    catch (error) { fail(error); return false; }
    // Getter параметров мог остановить движение прямо во время расчёта.
    if (finished) return false;
    const raw = from + point.value * range;
    const speed = point.velocity * range;
    velocity = Number.isFinite(speed) ? speed + 0 : 0;
    progress = Math.max(0, Math.min(1, point.value));
    position = !Number.isFinite(raw) || bounded && point.value >= 1 ? to
      : bounded && point.value <= 0 ? from : raw;
    return bounded && position === to ||
      Math.max(Math.abs(1 - point.value), Math.abs(point.velocity)) < CONVERGENCE_THRESHOLD;
  }

  function fail(error: unknown): void {
    finished = true;
    velocity = 0;
    reject(error);
  }

  function deliver(value: number): void {
    const outer = delivering;
    delivering = value;
    try { onStep(value); }
    catch (error) { fail(error); }
    delivering = outer;
    // Даже если onStep вызвал stop(), сам обработчик ещё может бросить.
    if (finished && outer === undefined) resolve();
  }

  function settle(value: number): void {
    if (finished) return;
    finished = true;
    if (value === to) progress = 1;
    else if (value === from) progress = 0;
    velocity = 0;
    if (delivering !== value) deliver(value);
  }
  const stop = (): void => settle(position);
  const complete = (): void => settle(to);

  function schedule(): void {
    if (pending || paused || finished) return;
    pending = true;
    let ready: boolean | undefined;
    const tick = (ts?: number): void => {
      if (ready === undefined) timer = true;
      if (!ready) return;
      ready = false;
      if (finished) return;
      if (!paused) {
        // Скраб допускает несколько проходов. Даже неподвижные часы должны завершиться.
        if (++frames >= MAX_FRAMES * 5) return stop();
        let dt = FIXED_DT_S;
        if (ts !== undefined && Number.isFinite(ts) && (last === undefined || ts > last)) {
          if (last !== undefined) dt = (ts - last) / 1000;
          last = ts;
        }
        time += (dt > 0 && Number.isFinite(dt) ? dt : FIXED_DT_S) * scale * units;
        if (scale < 0) {
          forward = 0;
          if (time <= 0) { time = 0; return settle(from); }
        }
        if (scale > 0 && (++forward >= MAX_FRAMES || time === Infinity)) return complete();
        if (sample() && scale > 0) return complete();
        if (!finished) deliver(position);
      }
      pending = false;
      schedule();
    };
    try {
      if (!timer && requestFrame(tick) !== 0 && !timer) ready = true;
      else setTimeout(() => { ready = timer = true; tick(); });
    } catch (error) { fail(error); }
  }

  if (prefersReducedMotion(opts.matchMedia) || from === to || !Number.isFinite(range)) complete();
  else {
    last = releaseTime(requestFrame);
    if (last !== undefined) finite(last);
    schedule();
  }

  return {
    get time() { return time; },
    get timeScale() { return scale; },
    set timeScale(value) { if (!Number.isNaN(value)) scale = value; },
    get progress() { return progress; },
    get velocity() { return velocity; },
    play() { if (paused) { paused = false; schedule(); } },
    pause() { paused = true; last = undefined; },
    reverse() { scale = -scale; },
    seek(t) {
      if (finished || Number.isNaN(t)) return;
      if (t === Infinity) return complete();
      forward = 0;
      time = Math.max(0, t);
      last = undefined;
      sample();
      if (!finished) deliver(position);
    },
    complete, stop, cancel: stop,
    then: done.then.bind(done),
  };
}
