/** Main-thread executor одной CSS-поверхности внутри общего SurfaceBatch. */

import { scaleSerializedVelocity } from '../compositor/sample.js';
import { CONVERGENCE_THRESHOLD, FIXED_DT_S, MAX_FRAMES } from '../internal/constants.js';
import { finiteOrZero } from '../internal/finite.js';
import {
  readSpringFromBasisUnchecked,
  sampleSpringFromBasisUnchecked,
} from '../internal/read-spring.js';
import type { RequestFrameFn } from '../motion-value.js';
import type { SpringParams } from '../spring.js';
import {
  settleChannels,
  storeChannels,
  writeChannels,
  RANGE_EPSILON,
  channelAt,
  cssAt,
  type AnimatableElement,
  type BoundGroup,
  type ChannelSnapshot,
  type CssChannel,
  type GroupKey,
  type GroupOwner,
  type GroupRecord,
} from './channels.js';
import { SurfaceBatch, type SurfaceUnit } from './surface-batch.js';

export type Ease = (k: number) => number;
export interface Tween {
  readonly _type: 'tween';
  readonly _spring?: never;
  readonly _durationMs: number;
  readonly _ease: Ease;
  readonly _times?: number[];
  readonly _curves?: Ease[];
}
export type MotionMode = { readonly _type: 'spring'; readonly _spring: SpringParams } | Tween;
export type { RequestFrameFn };

export function offset(mode: Tween, i: number, n: number): number {
  return mode._times?.[i] ?? i / (n - 1);
}

/** Как в sampleKeyframes: первый кадр точный, внутри выбираем последний из совпадающих. */
export function segment(mode: Tween, k: number, n: number): number {
  if (!k) return 0;
  let i = 0, end = n - 1;
  while (end - i > 1) {
    const m = (end + i) >>> 1;
    if (k < offset(mode, m, n)) end = m;
    else i = m;
  }
  return i;
}

/** Производная берётся внутри сегмента, не через скачок на соседний кадр. */
export function progressAt(mode: Tween, k: number, n: number, i: number, derivative = false): number {
  const start = offset(mode, i, n);
  const span = offset(mode, i + 1, n) - start;
  if (!span) return 0;
  const local = (k - start) / span;
  const ease = mode._curves?.[i] ?? mode._ease;
  if (derivative) {
    const a = Math.max(0, local - EASE_DERIV_H), b = Math.min(1, local + EASE_DERIV_H);
    return finiteOrZero((ease(b) - ease(a)) * 1000 / ((b - a) * span * mode._durationMs));
  }
  const result = !k && n > 2 ? 0 : ease(local);
  return Number.isFinite(result) ? result : local;
}

export interface MainUnitOptions {
  readonly _el: AnimatableElement;
  readonly _group: GroupKey;
  readonly _record: GroupRecord;
  readonly _bound: BoundGroup;
  readonly _mode: MotionMode;
  readonly _delayMs: number;
  readonly _batch: SurfaceBatch;
  readonly _onDone: (natural: boolean) => void;
  readonly _onRollback?: (() => void) | undefined;
  readonly _startPaused?: boolean | undefined;
}

const FIXED_DT_MS = FIXED_DT_S * 1000;
const EASE_DERIV_H = 1e-3;

/** Unit хранит семантику группы; scheduler и spring-basis принадлежат aggregate. */
export class MainUnit implements GroupOwner, SurfaceUnit {
  _batchSlot = -1;
  private _o: MainUnitOptions | undefined;
  private _paused: boolean;
  private _active = false;
  private _converged = false;
  /** Локальная фаза, не требующая вычитания больших абсолютных timestamps. */
  private _phaseMs: number;
  private _lastTs: number | undefined;
  private _frames = 0;
  private _tweenK = 0;
  private _renderedTweenK = 0;
  private _tweenDpdt = NaN;
  /**
   * Host-write в полёте (#196): применяемые значения — уже опубликованное
   * поколение поверхности для реентрантного capture/writeBack, хотя
   * rendered-снапшот фиксируется только после успешного возврата setter-а.
   */
  private _writing = false;

  constructor(options: MainUnitOptions) {
    this._o = options;
    this._paused = options._startPaused === true;
    this._phaseMs = -options._delayMs;
    try {
      options._batch._add(this, this._paused);
    } catch (error) {
      this._o = undefined;
      throw error;
    }
  }

  _captureNum(key: string): ChannelSnapshot | undefined {
    if (!this._o) return undefined;
    const o = this._o!;
    const channel = o._bound._numeric.find((item) => item._key === key);
    if (channel !== undefined) {
      // Во время host-write снимок обязан отдать применяемое поколение (#196):
      // hostile setter уже сделал значение видимым до возврата.
      const writing = this._writing;
      let velocity = this._active ? (writing ? channel._velocity : channel._renderedVelocity) : 0;
      if (this._active && o._mode._type === 'tween') {
        const k = this._liveTweenK(), stops = channel._stops;
        const n = stops?.length ?? 2;
        const i = segment(o._mode, k, n);
        const sampled = (stops ? stops[i + 1]! - stops[i]! : channel._to - channel._from) *
          this._tweenDerivative(k, n, i);
        velocity = finiteOrZero(sampled);
      }
      return { _value: writing ? channel._value : channel._renderedValue, _velocity: velocity };
    }
    const frozen = o._bound._transform?.[key];
    return frozen === undefined ? undefined : { _value: frozen, _velocity: 0 };
  }

  _captureCss(key: string): CssChannel | undefined {
    if (!this._o) return undefined;
    const channel = this._o!._bound._css;
    if (channel === undefined || channel._key !== key) return undefined;
    const writing = this._writing;
    const mode = this._o!._mode;
    const k = this._liveTweenK();
    const stops = channel._stops;
    const n = stops?.length ?? 2;
    const i = mode._type === 'tween' ? segment(mode, k, n) : 0;
    const dpdt = !this._active ? 0 : mode._type === 'tween'
      ? this._tweenDerivative(k, n, i)
      : writing ? channel._dpdt : channel._renderedDpdt;
    return {
      ...channel,
      _fromAst: stops?.[i] ?? channel._fromAst,
      _toAst: stops?.[i + 1] ?? channel._toAst,
      _dpdt: dpdt,
      _css: writing ? channel._css : channel._renderedCss,
    };
  }

  /** k текущего поколения: во время host-write — применяемый, иначе rendered. */
  private _liveTweenK(): number {
    return this._writing ? this._tweenK : this._renderedTweenK;
  }

  _numericKeys(): readonly string[] {
    return Object.keys(this._o?._bound._transform ?? {});
  }

  _supersede(replacement?: () => void): void {
    if (!this._o) return;
    replacement?.();
    this._batchAbort();
  }

  _rollback(): void {
    this._finish(false);
  }

  play(): void {
    if (!this._o || !this._paused || this._o._record._transition) return;
    this._lastTs = undefined;
    this._paused = false;
    try {
      this._o!._batch._activate(this);
    } catch (error) {
      this._paused = true;
      throw error;
    }
  }

  pause(): void {
    if (!this._o || this._paused || this._o._record._transition) return;
    this._paused = true;
    this._o!._batch._deactivate(this);
  }

  seek(tMs: number): void {
    if (!this._o || this._o._record._transition || !Number.isFinite(tMs)) return;
    const localMs = Math.max(0, tMs);
    this._active = true;
    // Seek задаёт локальную фазу без восстановления абсолютного timestamp.
    this._phaseMs = localMs;
    this._lastTs = undefined;
    if (this._compute()) this._settle();
    else if (this._o) this._write();
  }

  cancel(): void {
    if (!this._o || this._o._record._transition) return;
    this._batchAbort();
  }

  _updateStep(ts: number | undefined): void {
    if (!this._o || this._paused || this._o._record._transition) return;
    const dt = typeof ts === 'number' ? ts - (this._lastTs ?? ts) : NaN;
    this._lastTs = Number.isFinite(dt) ? ts : undefined;
    // Фаза накапливает dt напрямую, без вычитания двух почти равных MAX-чисел
    // после seek. Пересечение delay сохраняет весь frame-overshoot.
    this._phaseMs += this._lastTs === undefined ? FIXED_DT_MS : Math.max(0, dt);
    if (this._phaseMs >= 0) this._active = true;
    if (this._active) {
      this._frames++;
      if (
        this._compute() ||
        (this._frames >= MAX_FRAMES && this._phaseMs <= 0)
      ) this._converged = true;
    }
  }

  _renderStep(): void {
    if (!this._o || this._paused || this._o._record._transition) return;
    if (this._converged) this._settle();
    else if (this._active) this._write();
  }

  _batchAbort(): void {
    if (!this._o) return;
    this._writeBack();
    this._finish(false);
  }

  _batchRollback(): void {
    if (!this._o) return;
    this._paused = true;
    this._o!._onRollback?.();
  }

  private _compute(): boolean {
    const o = this._o!;
    const bound = o._bound;
    if (o._mode._type === 'tween') {
      if (this._phaseMs >= o._mode._durationMs) return true;
      const k = this._phaseMs / o._mode._durationMs;
      let n = 0, i = 0, progress = 0;
      for (const channel of bound._numeric) {
        const count = channel._stops?.length ?? 2;
        if (count !== n) {
          n = count;
          i = segment(o._mode, k, n);
          progress = progressAt(o._mode, k, n, i);
        }
        channel._value = channelAt(channel, progress, i);
      }
      const css = bound._css;
      if (css) {
        n = css._stops?.length ?? 2;
        i = segment(o._mode, k, n);
        css._css = cssAt(css, progressAt(o._mode, k, n, i), i);
      }
      this._tweenK = k;
      this._tweenDpdt = NaN;
      return false;
    }

    const basis = o._batch._springBasis(o._mode._spring, this._phaseMs / 1000);
    let converged = true;
    for (const channel of bound._numeric) {
      const range = channel._solverTo - channel._from;
      if (!Number.isFinite(range)) {
        // Нормализованный базис остаётся конечным даже когда физический span
        // переполняется; взвешенная позиция сохраняет представимый MAX ↔ -MAX.
        const { value, velocity } = sampleSpringFromBasisUnchecked(basis, channel._v0);
        channel._value = channelAt(channel, value);
        channel._velocity = scaleSerializedVelocity(
          velocity,
          channel._from,
          channel._solverTo,
        );
        converged = converged &&
          Math.abs(value - 1) < CONVERGENCE_THRESHOLD &&
          Math.abs(velocity) < CONVERGENCE_THRESHOLD;
        continue;
      }
      const { value, velocity } = readSpringFromBasisUnchecked(
        basis,
        channel._from,
        channel._solverTo,
        channel._v0,
      );
      channel._value = value;
      channel._velocity = velocity;
      const scale = Math.max(Math.abs(range), RANGE_EPSILON);
      converged = converged &&
        Math.abs(value - channel._solverTo) / scale < CONVERGENCE_THRESHOLD &&
        Math.abs(velocity) / scale < CONVERGENCE_THRESHOLD;
    }
    const css = bound._css;
    if (css !== undefined) {
      const { value, velocity } = sampleSpringFromBasisUnchecked(basis, css._v0);
      css._dpdt = velocity;
      css._css = cssAt(css, value);
      converged = converged &&
        Math.abs(value - 1) < CONVERGENCE_THRESHOLD &&
        Math.abs(velocity) < CONVERGENCE_THRESHOLD;
    }
    return converged;
  }

  private _cachedN = 0;
  private _tweenDerivative(k: number, n: number, i: number): number {
    if (k === this._tweenK && (!this._cachedN || this._cachedN === n) && !Number.isNaN(this._tweenDpdt)) {
      return this._tweenDpdt;
    }
    const value = progressAt(this._o!._mode as Tween, k, n, i, true);
    if (k === this._tweenK) {
      this._tweenDpdt = value;
      this._cachedN = n;
    }
    return value;
  }

  private _write(): void {
    const o = this._o!;
    const bound = o._bound;
    // Host-write и снапшот — одно поколение поверхности (#196): реентрантный
    // successor внутри setter-а видит применяемые значения через _writing,
    // а бросок хоста откатывает поколение (rendered остаётся последним
    // успешным) без stale repair-записи после потери lease.
    this._writing = true;
    try {
      writeChannels(o._el, o._group, bound);
    } finally {
      this._writing = false;
    }
    for (const channel of bound._numeric) {
      channel._renderedValue = channel._value;
      channel._renderedVelocity = channel._velocity;
    }
    if (bound._css !== undefined) {
      bound._css._renderedCss = bound._css._css;
      bound._css._renderedDpdt = bound._css._dpdt;
    }
    this._renderedTweenK = this._tweenK;
  }

  private _settle(): void {
    if (!this._o) return;
    const bound = this._o!._bound;
    settleChannels(bound);
    // Терминальная ветвь _compute выходит до обновления _tweenK: реентрантный
    // capture на settle-записи считал бы производную ПРОШЛОГО поколения при
    // финальном значении. Ноль в кэше производной (ключ — текущий _tweenK,
    // который capture и запросит) публикует скорость покоя без второй записи.
    this._cachedN = 0;
    this._tweenDpdt = 0;
    this._write();
    // Реентрантный successor внутри settle-записи уже потребил финальное
    // поколение и терминализировал unit: старый owner молча уступает (#196).
    if (!this._o) return;
    this._writeBack();
    this._finish(true);
  }

  private _writeBack(): void {
    const o = this._o!;
    // При вытеснении из setter уже видно применяемое поколение (#196).
    storeChannels(o._record, o._bound, !this._writing);
  }

  private _finish(natural: boolean): void {
    const o = this._o;
    if (!o) return;
    // Отзываем управление до потенциально реентрантной отписки от host.
    this._o = undefined;
    o._batch._remove(this, this._paused);
    if (o._record._owner === this) o._record._owner = undefined;
    o._onDone(natural);
  }
}
