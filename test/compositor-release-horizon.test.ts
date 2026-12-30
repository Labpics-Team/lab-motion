import { expect, it } from 'vitest';
import { compileSpringPlan, springCSS } from '../src/compositor/index.js';
import { solveSpring } from '../src/internal/solver.js';
import { MotionError } from '../src/motion/model.js';

it('keeps released motion within a quarter pixel even after the last keyframe', () => {
  const span = 1000, maxValueError = .25;
  for (const damping of [6, 19.999999, 20, 20.000001, 30]) {
    const spring = { mass: 1, stiffness: 100, damping };
    for (const v0 of [-20, -1, 1, 10, 20]) {
      const { nodes, duration } = compileSpringPlan({ spring, from: 0, to: span, property: 'x', v0, maxValueError });
      let worst = 0;
      for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1]!, b = nodes[i]!;
        for (const fraction of [.25, .5, .75, 1]) {
          const t = (a.percent + fraction * (b.percent - a.percent)) * duration / 100000;
          const progress = a.progress + fraction * (b.progress - a.progress);
          worst = Math.max(worst, Math.abs(progress - solveSpring(spring, t, v0).value));
        }
      }
      for (let step = 0; step <= 128; step++) {
        const t = duration / 1000 + step / 64;
        worst = Math.max(worst, Math.abs(1 - solveSpring(spring, t, v0).value));
      }
      expect(worst * span, `damping=${damping}, v0=${v0}`).toBeLessThanOrEqual(maxValueError);
    }
  }
});

it('distinguishes CSS input errors from unrepresentable physics', () => {
  expect(() => springCSS({ response: Number.MIN_VALUE })).toThrowError(expect.objectContaining({ code: 'LM089' }));
  expect(() => springCSS({ response: 1e8 })).toThrowError(expect.objectContaining({ code: 'LM091' }));
  expect(() => springCSS({ mass: 1, stiffness: 170, damping: 0 })).toThrow(MotionError);
});
