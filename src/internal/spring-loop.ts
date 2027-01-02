import { MotionParamError } from '../errors.js';
import type { RequestFrameFn } from '../motion-value.js';
import { CONVERGENCE_THRESHOLD, FIXED_DT_S, MAX_FRAMES } from './constants.js';
import { defaultRequestFrame, frameTime } from './request-frame.js';
import { solveSpring } from './solver.js';
import type { SpringParams } from './types.js';

export function finite(value: number): number {
  if (!Number.isFinite(value)) throw new MotionParamError('LM045: must be finite');
  return value;
}

export function releaseTime(request: RequestFrameFn): number | undefined {
  return request === defaultRequestFrame ? frameTime() : request.now?.();
}

const sample = { value: 0, velocity: 0 };

/** One clock per uninterrupted run. A replacement only changes the next input. */
export interface SpringLoop {
  _spring: SpringParams | null;
  _requestFrame: RequestFrameFn | null;
  _run?: (() => void) | null;
  _last?: number;
  _start?: number;
  _elapsed: number;
  _count: number;
  _v0: number;
  _epoch?: number;
  _step(position: number, speed: number, done: boolean): void;
  _fail(error: unknown): void;
}

export function schedule(loop: SpringLoop, timer?: boolean): void {
  // Undefined while requesting, true on admission, false after delivery. A late
  // host callback cannot steal the timer's frame or advance a successor.
  let ready: boolean | undefined;
  const tick = loop._run = (ts?: number): void => {
    if (tick !== loop._run) return;
    if (ready === undefined) timer = true;
    if (!ready) return;
    ready = false;
    const revision = loop._epoch;
    const elapsed = ts === undefined ? loop._elapsed + FIXED_DT_S
      : ((loop._last = ts) - (loop._start ??= ts)) / 1000;
    // Only a stalled clock is capped. A fast display or a large release velocity can need more frames.
    if (elapsed > loop._elapsed) loop._count = 0;
    loop._elapsed = elapsed;
    try {
      const { value, velocity } = solveSpring(loop._spring!, elapsed, loop._v0, sample);
      if (revision === loop._epoch) loop._step(value, velocity,
        ++loop._count >= MAX_FRAMES ||
        Math.abs(1 - value) < CONVERGENCE_THRESHOLD && Math.abs(velocity) < CONVERGENCE_THRESHOLD);
    } catch (error) {
      // A broken parameter or onStep fails this owner. After publication or a
      // reentrant retarget the error belongs to the old frame, not its successor.
      if (revision === loop._epoch) return loop._fail(error);
      try { if (tick === loop._run) schedule(loop, timer); }
      catch { /* The callback failed first, even if it threw undefined. */ }
      throw error;
    }
    if (tick === loop._run) schedule(loop, timer);
  };
  try {
    if (!timer && loop._requestFrame!(tick) !== 0 && !timer) ready = true;
    else if (tick === loop._run) setTimeout(() => { ready = timer = true; tick(); });
  } catch (error) {
    if (tick !== loop._run) throw error;
    loop._fail(error);
  }
}
