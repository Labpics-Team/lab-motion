import { expect, it } from 'vitest';
import { playhead } from '../src/motion/playhead.js';
import { harness } from './fixtures/motion-runtime.js';

it('a direction change samples one pose and hands its reversed velocity to the next spring', () => {
  const h = harness();
  let calls = 0;
  const run = playhead(h.runtime.animate(h.element, { x: [0, 100] }, {
    duration: 1000, ease(t) { calls++; return t * t; },
  }));
  run.seek(500);
  const onePose = calls;
  calls = 0;
  run.reverse();
  expect(calls).toBe(onePose);
  expect(h.x()).toBe(25);
  const next = h.runtime.animate(h.element, { x: 0 }, { spring: { mass: 1, stiffness: 100, damping: 20 } });
  h.step(1);
  expect(h.x()).toBeCloseTo((25 + 150 * .001) * Math.exp(-.01), 2);
  next.stop();
});

it('partial native seek commits the selected pose and its untouched sibling in one write', () => {
  const h = harness(true);
  const options = { duration: 1000, ease: 'linear' } as const;
  const both = h.runtime.animate(h.element, { x: 100, y: 200 }, options);
  const x = h.runtime.animate(h.element, { x: 100 }, options);
  h.effects[0]!.currentTime = 250;
  h.writes.length = 0;
  x.seek(750);
  expect([h.x(), h.y()]).toEqual([75, 50]);
  expect(h.writes).toHaveLength(1);
  h.step(100);
  expect([h.x(), h.y()]).toEqual([85, 70]);
  x.stop(); both.stop();
});
