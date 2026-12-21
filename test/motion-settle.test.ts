import { expect, it } from 'vitest';
import { solveSpring } from '../src/internal/solver.js';
import { RATE, SETTLE_MS, settle } from '../src/motion/settle.js';

it('snap samples and regrab velocities match the continuous spring in both directions', () => {
  const params = { mass: 1, stiffness: RATE ** 2, damping: 2 * RATE };
  let positionError = 0, speedError = 0;
  for (const to of [0, 1]) for (const from of [.001, .2, .5, .99, 1 - to]) {
    const span = to - from;
    for (const velocity of [-1000, -4, 0, 8, 1000]) {
      const curve = settle(from, to, velocity);
      const points = curve.easing.slice(7, -1).split(',').map(Number);
      expect([points[0], points.at(-1), curve.speed(SETTLE_MS)]).toEqual([from, to, 0]);
      expect(points.every(point => point >= 0 && point <= 1)).toBe(true);
      const speed = Math.min((1 - from) * RATE, Math.max(-from * RATE, velocity));
      for (let i = 0; i < points.length - 1; i++) {
        const ms = i * SETTLE_MS / (points.length - 1);
        const exact = solveSpring(params, ms / 1000, speed / span);
        positionError = Math.max(positionError, Math.abs(points[i]! - (from + exact.value * span)));
        speedError = Math.max(speedError, Math.abs(curve.speed(ms) - exact.velocity * span));
      }
    }
  }
  expect(positionError).toBeLessThan(5.01e-6);
  expect(speedError).toBeLessThan(1e-8);
});
