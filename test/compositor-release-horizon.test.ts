import { expect, it } from 'vitest';
import { compileSpringPlan, springCSS } from '../src/compositor/index.js';
import { solveSpring } from '../src/internal/solver.js';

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
  expect(() => springCSS({ mass: 1, stiffness: 170, damping: 0 })).toThrowError(expect.objectContaining({ code: 'LM091' }));
});

// In dimensionless time q = ωt, x is the step response and impulse is ω times
// the response to an initial unit velocity. Compute both independently of solver.ts.
function physical(q: number, dampingRatio: number): [number, number] {
  const z = dampingRatio;
  if (z === 1) return [1 - (1 + q) * Math.exp(-q), q * Math.exp(-q)];
  if (z < 1) {
    const d = Math.sqrt((1 - z) * (1 + z));
    const impulse = Math.exp(-z * q) * Math.sin(d * q) / d;
    return [1 - Math.exp(-z * q) * Math.cos(d * q) - z * impulse, impulse];
  }
  const d = Math.sqrt((z - 1) * (z + 1)), rate = 1 / (z + d);
  const impulse = -Math.exp(-rate * q) * Math.expm1(-2 * d * q) / (2 * d);
  return [1 - Math.exp(-rate * q) - rate * impulse, impulse];
}

it('keeps the duration continuous across zero release speed and bounds both root basis functions', () => {
  const tolerance = .001;
  for (const z of [.1, .37, .8, .999999, 1, 1.000001, 1.5, 6]) {
    const w = 20;
    const spring = { mass: 1, stiffness: w * w, damping: 2 * z * w };
    const plan = (v0: number) => compileSpringPlan({ property: 'x', from: 0, to: 1, spring, v0, tolerance });
    const { duration, nodes } = plan(0);
    expect(plan(-1e-10).duration).toBeCloseTo(duration, 6);
    expect(plan(1e-10).duration).toBeCloseTo(duration, 6);
    let error = 0;
    for (let i = 1; i < nodes.length; ++i) {
      const a = nodes[i - 1]!, b = nodes[i]!;
      const q = (a.percent + b.percent) * duration * w / 200_000;
      error = Math.max(error, Math.abs(physical(q, z)[0] - (a.progress + b.progress) / 2));
    }
    expect(error).toBeLessThan(tolerance);
    let tail = 0;
    for (let i = 0; i <= 256; i++) {
      const [x, impulse] = physical(duration * w / 1000 + i / 16, z);
      tail = Math.max(tail, Math.abs(1 - x), Math.abs(impulse));
    }
    expect(tail).toBeLessThanOrEqual(tolerance / 4);
  }
});
