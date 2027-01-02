import { MotionParamError } from './errors.js';
import { prefersReducedMotion, type MatchMediaLike } from './internal/media-query.js';
import { defaultRequestFrame } from './internal/request-frame.js';
import { validateSpringForFrameLoop, type SpringParams } from './spring.js';
import { toPhysics } from './internal/resolve-spring.js';
import { finite, releaseTime, schedule } from './internal/spring-loop.js';
import type { MotionValueOptions } from './motion-value.js';

export interface DriveOptions extends Omit<MotionValueOptions, 'initial'> {
  /** Finite starting position. */
  readonly from: number;
  /** Finite target. Equal endpoints finish without a frame. */
  readonly to: number;
  /** Called once per frame, including the exact endpoint. */
  readonly onStep: (value: number) => void;
  /** Inject the media query source to honor reduced motion. */
  readonly matchMedia?: MatchMediaLike | undefined;
}

/** Run once. Bounded properties such as opacity move monotonically toward the goal. */
export function drive(opts: DriveOptions): Promise<void> {
  return driveWith(opts, toPhysics);
}

export type PhysicalDriveOptions = Omit<DriveOptions, 'spring'> & { readonly spring: SpringParams };

export function drivePhysical(opts: PhysicalDriveOptions): Promise<void> {
  return driveWith(opts);
}

// Both callers share the exact same endpoint, reduced-motion and delivery semantics.
function driveWith(opts: DriveOptions, normalize?: typeof toPhysics): Promise<void> {
  const { from, to, spring: input, onStep, initialVelocity = 0, requestFrame = defaultRequestFrame } = opts;
  if (!Number.isFinite(from)) throw new MotionParamError('LM023: finite from required');
  if (!Number.isFinite(to)) throw new MotionParamError('LM024: finite to required');
  if (!Number.isFinite(initialVelocity)) throw new MotionParamError('LM025: finite initialVelocity required');
  const spring = normalize ? normalize(input) : input as SpringParams;
  validateSpringForFrameLoop(spring);
  const clamp = opts.clamp ?? !input.bounce;
  const range = to - from;
  if (from === to || prefersReducedMotion(opts.matchMedia) || !Number.isFinite(range)) {
    if (from !== to) onStep(to);
    return Promise.resolve();
  }
  const start = releaseTime(requestFrame);
  if (start !== undefined) finite(start);
  // Keep the solver velocity normalized. Multiplying back by a large range could overflow.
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
