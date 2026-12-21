import { expect, it, vi } from 'vitest';
import { Run } from '../src/motion/runtime.js';
import { harness } from './fixtures/motion-runtime.js';

it('frame sampling retains the channel topology until completion', async () => {
  const h = harness();
  const own = vi.spyOn(Run.prototype, '_own');
  const run = h.runtime.animate(h.element, { x: 100, y: 200, width: 50 }, {
    duration: 1000, ease: 'linear',
  });
  const groups = [...new Set(own.mock.calls.map(([track]) => track._group))];
  const topology = groups.map(group => group._tracks);
  own.mockRestore();
  try {
    for (const time of [250, 750]) {
      h.step(time);
      groups.forEach((group, i) => expect(group._tracks).toBe(topology[i]));
      expect(h.x()).toBe(time / 10); expect(h.y()).toBe(time / 5);
      expect(h.values.get('width')).toBe(time / 20 + 'px');
    }
    h.step(1000);
    expect(await run.finished).toEqual({ status: 'finished' });
    expect(h.x()).toBe(100); expect(h.y()).toBe(200);
    expect(h.values.get('width')).toBe('50px');
    expect(groups.every(group => group._tracks.length === 0)).toBe(true);
    expect(h.updates.size + h.renders.size).toBe(0);
  } finally { run.stop(); }
});

it('taking one axis before paint leaves the other on its own phase', async () => {
  const h = harness();
  const options = { duration: 1000, ease: 'linear' } as const;
  const x = h.runtime.animate(h.element, { x: 100 }, options);
  const y = h.runtime.animate(h.element, { y: 200 }, options);
  h.step(160);
  const before = [h.x(), h.y()];
  let next: ReturnType<typeof h.runtime.animate> | undefined;
  const off = h.host.frame.update(() => {
    off();
    next = h.runtime.animate(h.element, { x: 0 }, options);
    expect([h.x(), h.y()]).toEqual(before);
  });
  h.step(168);
  expect(await x.finished).toEqual({ status: 'stopped' });
  expect(y.state).toBe('running');
  expect(h.x()).toBe(16); expect(h.y()).toBeCloseTo(33.6);
  h.step(200);
  expect(h.x()).toBeCloseTo(16 * (1 - 32 / 1000));
  expect(h.y()).toBe(40);
  next?.finish(); y.finish();
});

it('a spring takes the velocity of the visible frame, not of a later unpublished phase', () => {
  const h = harness();
  h.runtime.animate(h.element, { x: [0, 100] }, { duration: 1000, ease: t => t * t });
  h.step(250);
  expect(h.x()).toBe(6.25);
  let now = 500;
  h.host.now = () => now;
  const next = h.runtime.animate(h.element, { x: 0 }, { spring: { mass: 1, stiffness: 100, damping: 20 } });
  expect(h.x()).toBe(6.25);
  h.step(now = 510);
  // A critical spring from 6.25 px with the visible tangent of 50 px/s.
  expect(h.x()).toBeCloseTo(Math.exp(-.1) * (6.25 + 112.5 * .01), 2);
  next.finish();
});
