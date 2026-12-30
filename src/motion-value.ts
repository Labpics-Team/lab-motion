import { defaultRequestFrame } from './internal/request-frame.js';
import { resolveSpring } from './internal/resolve-spring.js';
import { finite, releaseTime, schedule, type SpringLoop } from './internal/spring-loop.js';
import type { MotionResult, MotionSpring, SpringParams } from './internal/types.js';

/** Timestamp in milliseconds, or no timestamp to advance one fixed step. */
export type RequestFrameFn = {
  (cb: (ts?: number) => void): number;
  /** Current time in the same milliseconds as the callback, if known before the first frame. */
  readonly now?: () => number | undefined;
};

export interface MotionValueOptions {
  readonly initial: number;
  /** response in ms and bounce in [0, 1), or mass, stiffness and damping. */
  readonly spring: MotionSpring;
  /** Supply a shared or deterministic frame clock. */
  readonly requestFrame?: RequestFrameFn | undefined;
  /** Limit output to the start and target. Defaults to false for a requested bounce. */
  readonly clamp?: boolean | undefined;
  /** Velocity at release, in units per second. */
  readonly initialVelocity?: number | undefined;
}

const EPSILON = 1e-10;
const noop = () => {};

/** A numeric spring. Retargeting keeps the last position and velocity. */
export class MotionValue {
  declare private _value: number;
  declare private _velocity: number;
  declare private readonly _clamp: boolean;
  declare private _listeners?: Map<(value: number) => void, () => void>;
  declare private _pending?: Promise<MotionResult>;
  declare private _resolve?: (result: MotionResult) => void;
  declare private _target: number;
  declare private _from: number;
  declare private _range: number;
  /** @internal */ declare _spring: SpringParams | null;
  /** @internal */ declare _requestFrame: RequestFrameFn | null;
  /** @internal Current frame, undefined at rest, null after interruption. */
  declare _run?: SpringLoop['_run'];
  /** @internal */ declare _last?: number;
  /** @internal */ declare _start?: number;
  /** @internal */ declare _elapsed: number;
  /** @internal */ declare _count: number;
  /** @internal */ declare _v0: number;
  /** @internal Invalidate a read if a getter or listener replaced this movement. */
  _epoch: number = 0;

  constructor({ initial, initialVelocity = 0, spring, requestFrame = defaultRequestFrame, clamp }: MotionValueOptions) {
    this._value = this._target = finite(initial);
    this._spring = resolveSpring(spring);
    this._clamp = clamp ?? !spring.bounce;
    this._velocity = finite(initialVelocity);
    this._requestFrame = requestFrame;
  }

  get value(): number { return this._value; }
  get velocity(): number { return this._velocity; }

  /** Resolves for this target, including interruption by a new target. */
  get finished(): Promise<MotionResult> {
    return this._pending ??= new Promise(resolve => {
      this._resolve = resolve;
      if (!this._run) this._settle(this._run === null);
    });
  }

  private _settle(stopped: boolean): void {
    this._resolve?.({ status: stopped ? 'stopped' : 'finished' });
    this._resolve = undefined;
  }

  /** Immediately delivers the current value. Call the returned function to unsubscribe. */
  onChange(cb: (value: number) => void): () => void {
    if (!this._spring) return noop;
    let listeners: Map<typeof cb, () => void> | null = this._listeners ??= new Map();
    const existing = listeners.get(cb);
    const off = existing ?? (() => {
      listeners?.delete(cb);
      listeners = null;
      cb = noop;
    });
    listeners.set(cb, off);
    try { cb(this._value); }
    catch (error) { if (!existing) off(); throw error; }
    return off;
  }

  destroy(): void {
    this.stop();
    this._spring = this._requestFrame = null;
    this._listeners?.forEach(off => off());
  }

  stop(): void {
    if (this._run) {
      this._epoch++;
      this._run = null;
      this._settle(true);
    }
  }
  cancel(): void { this.stop(); }

  /** @internal */
  _fail(error: unknown): never {
    this.stop();
    throw error;
  }

  snapTo(target: number): void {
    if (!this._spring) return;
    const changed = finite(target) !== this._target;
    if (!changed && !this._run && this._value === target && !this._velocity) return;
    this._settle(changed);
    if (changed || this._run === null) this._pending = undefined;
    this._run = undefined;
    const failure = this._emit(this._target = target, 0);
    if (failure) throw failure[0];
  }

  private _emit(value: number, velocity: number): [unknown] | undefined {
    this._epoch++;
    this._value = value;
    this._velocity = velocity;
    let failure: [unknown] | undefined;
    this._listeners?.forEach((off, cb) => {
      try { cb(value); }
      catch (error) { off(); failure ??= [error]; }
    });
    return failure;
  }

  /** Start from the displayed pose. With a custom clock, pass the release timestamp in ms. */
  setTarget(target: number, time?: number): void {
    if (!this._spring) return;
    const revision = this._epoch, from = this._value, speed = this._velocity;
    const idle = target === from && Math.abs(speed) < EPSILON;
    if (finite(target) === this._target && (this._run || idle)) return;
    time ??= this._run ? this._last : releaseTime(this._requestFrame!);
    if (revision !== this._epoch || !this._spring) return;
    if (time !== undefined) finite(time);
    this._epoch++;
    this._settle(true);
    this._pending = undefined;
    this._target = target;
    if (idle) { this._run = undefined; this._velocity = 0; return; }
    this._start = this._last = time;
    this._count = this._elapsed = 0;
    this._from = from;
    // При броске вдоль второй оси скорость есть даже при нулевом остатке пути.
    let range = target - from;
    if (speed && Math.abs(range) <= EPSILON)
      range = Math.sign(speed) * Math.max(EPSILON, Math.abs(from) * Number.EPSILON);
    this._range = range;
    const normalized = speed / range;
    this._v0 = Number.isFinite(normalized) ? normalized : 0;
    if (!this._run) schedule(this);
  }

  /** @internal */
  _step(value: number, velocity: number, done: boolean): [unknown] | void {
    const from = this._from, range = this._range, clamp = this._clamp, target = this._target;
    const next = clamp && (value <= 0 || from === target) ? from : clamp && value >= 1 ? target : from + value * range;
    const speed = velocity * range;
    if (done || Math.abs(range) < EPSILON || !Number.isFinite(next) || !Number.isFinite(speed)) this.snapTo(target);
    else return this._emit(next, speed);
  }
}
