import { defaultRequestFrame } from './internal/request-frame.js';
import { validateSpringForFrameLoop } from './spring.js';
import { springSettings } from './internal/resolve-spring.js';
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
export type PhysicalValueOptions = Omit<MotionValueOptions, 'spring'> & { readonly spring: SpringParams };

export class PhysicalMotionValue {
  /** @internal */ declare _value: number;
  /** @internal */ declare _velocity: number;
  declare private readonly _clamp: boolean;
  declare private _listeners?: Map<(value: number) => void, () => void>;
  /** @internal */ protected _prepare?(time?: number): true | void;
  /** @internal */ protected _settle?(stopped: boolean, reset?: boolean): void;
  /** @internal */ declare _target: number;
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

  constructor({ initial, initialVelocity = 0, spring, requestFrame = defaultRequestFrame, clamp = true }: PhysicalValueOptions) {
    this._value = this._target = finite(initial);
    validateSpringForFrameLoop(spring);
    this._spring = spring;
    this._clamp = clamp;
    this._velocity = finite(initialVelocity);
    this._requestFrame = requestFrame;
  }

  get value(): number { return this._value; }
  /** Analytical velocity in units/s, including when the output is clamped. */
  get velocity(): number { return this._velocity; }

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

  /** Stop permanently and release listeners and clock. */
  destroy(): void {
    this.stop();
    this._spring = this._requestFrame = null;
    this._listeners?.forEach(off => off());
  }

  /** Hold the displayed pose and velocity. A later setTarget() can resume from them. */
  stop(): void {
    if (this._run) {
      this._epoch++;
      this._run = null;
      this._settle?.(true);
    }
  }

  /** @internal */
  _fail(error: unknown): never {
    this.stop();
    throw error;
  }

  /** Immediately reach the requested value with zero velocity. */
  snapTo(target: number): void {
    if (!this._spring) return;
    const changed = finite(target) !== this._target;
    if (!changed && !this._run && this._value === target && !this._velocity) return;
    this._settle?.(changed, changed || this._run === null);
    this._run = undefined;
    this._emit(this._target = target, 0);
  }

  private _emit(value: number, velocity: number): void {
    this._epoch++;
    this._value = value;
    this._velocity = velocity;
    let failure: [unknown] | undefined;
    this._listeners?.forEach((off, cb) => {
      try { cb(this._value); }
      catch (error) { off(); failure ??= [error]; }
    });
    if (failure) throw failure[0];
  }

  /**
   * Retarget from the displayed position and velocity. An identical active target is a no-op.
   * To continue a gesture, pass the release timestamp in milliseconds on the requestFrame clock.
   */
  setTarget(target: number, time?: number): void {
    if (!this._spring) return;
    const from = this._value, speed = this._velocity;
    const idle = target === from && Math.abs(speed) < EPSILON;
    if (finite(target) === this._target && (this._run || idle)) return;
    if (!this._run) this._last = undefined;
    if (this._prepare?.(time)) return;
    this._epoch++;
    this._target = target;
    if (idle) { this._run = undefined; this._velocity = 0; return; }
    this._start = this._last = time ?? this._last;
    this._count = this._elapsed = 0;
    this._from = from;
    // Preserve a release impulse even if the span is zero or smaller than a ULP.
    const distance = target - from;
    const range = speed && Math.abs(distance) <= EPSILON
      ? Math.sign(speed) * Math.max(EPSILON, Math.abs(from) * Number.EPSILON)
      : distance;
    this._range = range;
    const normalized = speed / range;
    this._v0 = Number.isFinite(normalized) ? normalized : 0;
    if (!this._run) schedule(this);
  }

  /** @internal */
  _step(value: number, velocity: number, done: boolean): void {
    const from = this._from, range = this._range, clamp = this._clamp, target = this._target;
    const raw = from + value * range;
    // Ordered bounds preserve the sign of a zero-length release at ±0.
    const next = !clamp ? raw : Math.max(
      from <= target ? from : target, Math.min(from <= target ? target : from, raw),
    );
    const speed = velocity * range;
    if (!done && Math.abs(range) >= EPSILON && Number.isFinite(next) && Number.isFinite(speed)) this._emit(next, speed);
    else this.snapTo(target);
  }
}

/**
 * An observable numeric spring. The physical core owns the clock and trajectory.
 * This public entry also accepts response in ms and supports createPresenceTransition.
 */
export class MotionValue extends PhysicalMotionValue {
  constructor({ initial, initialVelocity, spring, clamp, requestFrame }: MotionValueOptions) {
    const [params, bounded] = springSettings(spring);
    super({ initial, spring: params, clamp: clamp ?? bounded, initialVelocity, requestFrame });
  }

  declare private _pending?: Promise<MotionResult>;
  declare private _resolve?: (result: MotionResult) => void;

  /** @internal */
  protected override _prepare(time?: number): true | void {
    const revision = this._epoch;
    if (!this._run) time ??= releaseTime(this._requestFrame!);
    if (revision !== this._epoch || !this._spring) return true;
    if (time !== undefined) this._last = finite(time);
    this._settle(true, true);
  }

  /** @internal */
  protected override _settle(stopped: boolean, reset?: boolean): void {
    this._resolve?.({ status: stopped ? 'stopped' : 'finished' });
    this._resolve = undefined;
    if (reset) this._pending = undefined;
  }

  /** Stop this target and preserve velocity for the next one. */
  cancel(): void { this.stop(); }

  /**
   * Resolves to { status: 'finished' } on arrival or snapTo the same target.
   * Replacing the target, stopping, cancelling or destroying yields { status: 'stopped' }.
   * The same active target keeps the same promise. No promise is allocated until read.
   */
  get finished(): Promise<MotionResult> {
    return this._pending ??= new Promise(resolve => {
      this._resolve = resolve;
      if (!this._run) this._settle(this._run === null);
    });
  }
}
