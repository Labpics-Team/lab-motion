import { MotionParamError } from './errors.js';
import type { MatchMediaLike } from './internal/media-query.js';
import { MotionValue, type MotionValueOptions } from './motion-value.js';

export interface DriveOptions extends Omit<MotionValueOptions, 'initial'> {
  readonly from: number;
  readonly to: number;
  /** Called once per frame, including the exact endpoint. */
  readonly onStep: (value: number) => void;
  readonly matchMedia?: MatchMediaLike | undefined;
}

/**
 * Read the reduced-motion preference from an injected matchMedia.
 * Returns false (= no preference) if matchMedia is absent or throws.
 */
function prefersReducedMotion(matchMedia: MatchMediaLike | undefined): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Run once. Bounded properties such as opacity move monotonically toward the goal. */
export function drive(opts: DriveOptions): Promise<void> {
  const { from, to, onStep, initialVelocity = 0 } = opts;
  if (!Number.isFinite(from)) throw new MotionParamError('LM023: finite from required');
  if (!Number.isFinite(to)) throw new MotionParamError('LM024: finite to required');
  if (!Number.isFinite(initialVelocity)) throw new MotionParamError('LM025: finite initialVelocity required');
  const clamp = opts.clamp ?? !opts.spring?.bounce;
  const value = new MotionValue({ initial: from, initialVelocity, spring: opts.spring, requestFrame: opts.requestFrame, clamp });
  if (from === to) return Promise.resolve();
  if (prefersReducedMotion(opts.matchMedia) || !Number.isFinite(to - from)) {
    onStep(to);
    return Promise.resolve();
  }
  let last = from;
  // onChange sends an initial snapshot, drive only sends animation frames.
  let subscribed = false;
  value.onChange(next => {
    if (!subscribed) return;
    last = clamp ? (from < to ? Math.max(last, next) : Math.min(last, next)) : next;
    if (clamp && last === to) value.stop();
    onStep(last);
  });
  subscribed = true;
  value.setTarget(to);
  return value.finished.then(() => value.destroy());
}
