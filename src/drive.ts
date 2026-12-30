import { MotionParamError } from './errors.js';
import { prefersReducedMotion, type MatchMediaLike } from './internal/media-query.js';
import { defaultRequestFrame } from './internal/request-frame.js';
import { resolveSpring } from './internal/resolve-spring.js';
import { finite, releaseTime, schedule } from './internal/spring-loop.js';
import type { MotionValueOptions } from './motion-value.js';

export interface DriveOptions extends Omit<MotionValueOptions, 'initial'> {
  readonly from: number;
  readonly to: number;
  /** Called once per frame, including the exact endpoint. */
  readonly onStep: (value: number) => void;
  readonly matchMedia?: MatchMediaLike | undefined;
}

/** Run once. Bounded properties such as opacity move monotonically toward the goal. */
export function drive(opts: DriveOptions): Promise<void> {
  const { from, to, onStep, initialVelocity = 0, requestFrame = defaultRequestFrame } = opts;
  if (!Number.isFinite(from)) throw new MotionParamError('LM023: finite from required');
  if (!Number.isFinite(to)) throw new MotionParamError('LM024: finite to required');
  if (!Number.isFinite(initialVelocity)) throw new MotionParamError('LM025: finite initialVelocity required');
  const spring = resolveSpring(opts.spring);
  const clamp = opts.clamp ?? !opts.spring.bounce;
  const range = to - from;
  if (from === to || prefersReducedMotion(opts.matchMedia) || !Number.isFinite(range)) {
    if (from !== to) onStep(to);
    return Promise.resolve();
  }
  const start = releaseTime(requestFrame);
  if (start !== undefined) finite(start);
  // Keep speed in strokes/s: a large range can overflow even when every position fits.
  const velocity = initialVelocity / range;
  let last = 0;
  return new Promise((resolve, reject) => {
    schedule({
      _spring: spring, _requestFrame: requestFrame, _start: start, _elapsed: 0, _count: 0,
      _v0: Number.isFinite(velocity) ? velocity : 0,
      _fail: reject,
      _step(progress, speed, done) {
        last = clamp ? Math.max(last, progress) : progress;
        const position = last === 1 ? to : from + last * range;
        done ||= (clamp && last >= 1) || !Number.isFinite(position) || !Number.isFinite(speed);
        try {
          onStep(done ? to : position);
          if (done) { this._run = null; resolve(); }
        } catch (error) { this._run = null; reject(error); }
      },
    });
  });
}
