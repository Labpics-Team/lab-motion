import { describe, expect, it } from 'vitest';
import { DEFAULT_TOLERANCE, springCSS } from '../src/compositor/index.js';
import { maxValueError, parseCssLinear } from '../src/compositor/error-bound.js';
import { MotionParamError } from '../src/errors.js';
import { MotionError } from '../src/motion/model.js';
import { spring } from '../src/spring.js';
import { springFromDurationBounce } from '../src/tokens/index.js';

describe('springCSS', () => {
  it.each([
    { response: 420, bounce: .2 },
    { response: 420, bounce: 0 },
    { response: 350, bounce: .6 },
    { response: 420, bounce: .95 },
    { mass: 1, stiffness: 170, damping: 26 },
    { mass: 3, stiffness: 300, damping: 60 },
    { mass: 1, stiffness: 100, damping: 40 },
    { mass: 1, stiffness: 1e10, damping: 2e5 },
  ])('tracks the physical spring until and after the CSS transition ends: %o', input => {
    const params = input.response !== undefined
      ? springFromDurationBounce(input.response / 1000, input.bounce)
      : input;
    const [time, easing] = springCSS(input).split('ms ');
    const durationMs = Number(time);
    expect(durationMs).toBeGreaterThan(0);
    expect(easing).toMatch(/^linear\(0(?:, *\d*\.?\d+ \d*\.?\d+%)+, *1\)$/);
    const nodes = parseCssLinear(easing);
    expect(nodes[0]).toEqual({ progress: 0, percent: 0 });
    expect(nodes.at(-1)).toEqual({ progress: 1, percent: 100 });
    expect(nodes.every(({ percent }, i) => !i || nodes[i - 1].percent < percent)).toBe(true);
    expect(maxValueError(easing, { spring: params, durationMs })).toBeLessThanOrEqual(DEFAULT_TOLERANCE);

    // Check the physical trajectory past the cut: the first crossing can hide another bounce.
    let lastVisible = 0;
    for (let i = 0; i <= 4096; i++) {
      const t = i / 2048;
      if (Math.abs(1 - spring(params, t * durationMs / 1000).value) > .0015) lastVisible = t;
    }
    expect(lastVisible).toBeLessThan(1);
    expect(lastVisible).toBeGreaterThan(.8);
  });

  it('keeps both coordinates short and preserves the visible peak in a reusable CSS token', () => {
    const input = { response: 420, bounce: .2 };
    const token = springCSS(input);
    expect(token).toBe(springCSS({ ...input }));
    expect(token).not.toMatch(/\.\d{5}/);
    expect(token.length).toBeLessThan(360);
    const nodes = parseCssLinear(token.split('ms ')[1]);
    expect(Math.max(...nodes.map(node => node.progress))).toBeCloseTo(1.015, 2);
  });

  it('samples the validated spring without rereading physical getters', () => {
    let reads = 0;
    const input = { mass: 1, get stiffness() { return ++reads === 1 ? 170 : NaN; }, damping: 26 };
    expect(springCSS(input)).toBe(springCSS({ mass: 1, stiffness: 170, damping: 26 }));
    expect(reads).toBe(1);
  });

  it('rejects invalid, mixed and unrepresentable springs instead of emitting broken CSS', () => {
    for (const input of [null, [], 1, { response: 0 }, { response: NaN }, { bounce: 1 }, { bounce: -.1 },
      { response: 420, bounc: .2 }, { response: 420, get unknown() { throw new Error(); } },
      { mass: 1, stiffness: 100, damping: 10, duration: 420 },
      { mass: 1, stiffness: 100, damping: 0 },
      { duration: .42 }, { mass: 1 }, { mass: 1, stiffness: 100, damping: 10, bounce: .2 }]) {
      expect(() => Reflect.apply(springCSS, undefined, [input])).toThrow(MotionError);
    }
    expect(() => springCSS({ response: 420, bounce: .99 })).toThrow(MotionParamError);
  });
});
