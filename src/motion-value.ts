import { MotionParamError } from './errors.js';
import { CONVERGENCE_THRESHOLD, MAX_FRAMES, FIXED_DT_S } from './internal/constants.js';
import { defaultRequestFrame } from './internal/request-frame.js';
import { resolveSpring } from './internal/resolve-spring.js';
import { solveSpring } from './internal/solver.js';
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
const solverSample = { value: 0, velocity: 0 };
const noop = () => {};

function finite(v: number): number {
  if (!Number.isFinite(v)) throw new MotionParamError('LM045: finite value required');
  return v;
}

/** A numeric spring. Retargeting keeps the last position and velocity. */
export class MotionValue {
  declare private _value: number;
  declare private _velocity: number;
  declare private _spring: SpringParams | null;
  declare private readonly _clamp: boolean;
  declare private _requestFrame: RequestFrameFn | null;
  declare private _listeners?: Map<(value: number) => void, () => void>;
  declare private _pending?: Promise<MotionResult>;
  declare private _resolve?: (result: MotionResult) => void;
  declare private _run?: (() => void) | null;
  declare private _from: number;
  declare private _target: number;
  declare private _range: number;
  declare private _v0: number;
  declare private _elapsed: number;
  declare private _start?: number;
  declare private _last?: number;
  declare private _count: number;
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

  /** Start from the displayed pose. With a custom clock, pass the release timestamp in ms. */
  setTarget(target: number, time?: number): void {
    if (!this._spring) return;
    const from = this._value, speed = this._velocity, revision = this._epoch;
    const idle = target === from && Math.abs(speed) < EPSILON;
    if (finite(target) === this._target && (this._run || idle)) return;
    // Explicit release wins. During continuous tracking preserve the last displayed frame.
    time ??= this._run ? this._last : this._requestFrame!.now?.();
    if (revision !== this._epoch || !this._spring) return;
    if (time !== undefined) finite(time);
    this._epoch++;
    this._settle(true);
    this._pending = undefined;
    this._target = target;
    if (idle) { this._run = undefined; this._velocity = 0; return; }
    this._from = from;
    // A sideways throw can carry speed with zero remaining distance. Use a
    // representable signed span so the normalized speed cannot poison later frames.
    const span = target - from;
    this._range = Math.abs(span) <= EPSILON && speed
      ? Math.sign(speed) * Math.max(EPSILON, Math.abs(from) * Number.EPSILON) : span;
    const v0 = speed / this._range;
    this._v0 = Number.isFinite(v0) ? v0 : 0;
    this._start = this._last = time;
    this._count = this._elapsed = 0;
    if (!this._run) this._schedule();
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

  snapTo(target: number): void {
    if (!this._spring) return;
    const changed = finite(target) !== this._target;
    if (!changed && !this._run && this._value === target && !this._velocity) return;
    this._settle(changed);
    if (changed || this._run === null) this._pending = undefined;
    this._run = undefined;
    this._emit(this._target = target);
  }

  private _schedule(timer?: boolean): void {
    let ready: boolean | undefined;
    // The callback is also the ticket: a duplicate or late delivery cannot advance its successor.
    const tick = (ts?: number) => {
      if (tick !== this._run) return;
      if (ready === undefined) timer = true;
      if (!ready) return;
      ready = false;
      this._elapsed = ts === undefined ? this._elapsed + FIXED_DT_S : ((this._last = ts) - (this._start ??= ts)) / 1000;
      const epoch = this._epoch;
      const { value, velocity } = solveSpring(this._spring!, this._elapsed, this._v0, solverSample);
      const range = this._range;
      const next = this._clamp && (value <= 0 || this._from === this._target) ? this._from : this._clamp && value >= 1 ? this._target : this._from + value * range;
      const speed = velocity * range;
      if (epoch === this._epoch) {
        if ((++this._count >= MAX_FRAMES && this._elapsed <= 0) ||
          (Math.abs(range) < EPSILON && !this._v0) ||
          Math.max(Math.abs(1 - value), Math.abs(velocity)) < CONVERGENCE_THRESHOLD ||
          !Number.isFinite(next) || !Number.isFinite(speed)) this.snapTo(this._target);
        else return this._emit(next, speed, tick, timer);
      }
      if (tick === this._run) this._schedule(timer);
    };
    this._run = tick;
    try {
      if (!timer && this._requestFrame!(tick) === 0) timer = true;
      if (!timer) ready = true;
      else if (tick === this._run) setTimeout(() => { ready = true; tick(); });
    } catch (error) {
      if (tick === this._run) this.stop();
      throw error;
    }
  }

  private _emit(value: number, velocity = 0, tick?: () => void, timer?: boolean): void {
    this._epoch++;
    this._value = value;
    this._velocity = velocity;
    let failure: [unknown] | undefined;
    this._listeners?.forEach((off, cb) => {
      try { cb(value); }
      catch (error) {
        off();
        failure ??= [error];
      }
    });
    try { if (tick && tick === this._run) this._schedule(timer); }
    finally { if (failure) throw failure[0]; }
  }
}
