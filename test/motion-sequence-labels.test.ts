import { expect, it } from 'vitest';
import { scope, MotionError, sequence } from '../src/motion/index.js';
import { createTimeline } from '../src/timeline/index.js';
import { harness } from './fixtures/motion-runtime.js';

const linear = { duration: 100, ease: 'linear' } as const;

it('holds the longest end across nested overlaps and seeks the entire scene together', async () => {
  const a = harness(), b = harness(), c = harness();
  const run = a.runtime.sequence([
    [[a.element, b.element], { x: 100 }, { ...linear, stagger: 20 }],
    'content',
    [c.element, { x: 40 }, { ...linear, duration: 40, at: '<' }],
    [c.element, { y: 100 }, { ...linear, at: 'content-=30' }],
    [a.element, { y: 100 }, { ...linear, at: '+=10' }],
  ], { delay: 10 });
  run.pause();
  expect(run.duration).toBe(310);
  for (const t of [110, 225, 30, 30, 0, 165]) {
    run.seek(t);
    const pose = (start: number, length = 100) => Math.max(0, Math.min(length, t - start));
    expect([a.x(), b.x(), c.x(), c.y(), a.y()]).toEqual([pose(10), pose(30), pose(10, 40), pose(100), pose(210)]);
  }
  run.play(); a.step(145);
  expect(await run.finished).toEqual({ status: 'finished' });
  expect(a.y()).toBe(100);
});

it('delegates independent tracks ending together without scheduling a scene frame', async () => {
  const a = harness(true), b = harness(true);
  const run = a.runtime.sequence([
    [a.element, { x: 100 }, linear], 'end',
    [b.element, { x: 50 }, { ...linear, at: 'end-=50', duration: 50 }],
  ]);
  expect(a.updates.size + a.renders.size).toBe(0);
  expect(a.effects[0]!.timing.delay).toBe(0);
  expect(b.effects[0]!.timing.delay).toBe(50);
  run.pause(); run.seek(75);
  expect([a.pose('x'), b.pose('x')]).toEqual([75, 25]);
  run.play(); a.effects.at(-1)!.complete(); await Promise.resolve();
  expect(run.state).toBe('running');
  b.effects.at(-1)!.complete();
  expect(await run.finished).toEqual({ status: 'finished' });
});

it('keeps an early endpoint scrubbable without a render loop until the last step ends', async () => {
  const a = harness(true), b = harness(true);
  const run = a.runtime.sequence([
    [a.element, { x: 100 }, linear], 'ready',
    [b.element, { x: 100 }, { ...linear, at: 'ready-=25' }],
  ]);
  expect(a.effects[0]?.timing.endDelay).toBe(75);
  expect(a.renders.size).toBe(0);
  for (const time of [150, 20, 110, 70]) {
    run.seek(time);
    expect([a.pose('x'), b.pose('x')]).toEqual([Math.min(time, 100), Math.max(0, time - 75)]);
  }
  run.finish();
  expect(await run.finished).toEqual({ status: 'finished' });
});

it('does not stretch the faster axis when two steps share transform', () => {
  const h = harness(true);
  const run = h.runtime.sequence([
    [h.element, { x: 100 }, linear],
    [h.element, { y: 100 }, { ...linear, at: '<', duration: 200 }],
  ]);
  try {
    for (const time of [150, 50, 120, 0]) {
      run.seek(time);
      expect([h.pose('x'), h.pose('y')]).toEqual([Math.min(100, time), time / 2]);
    }
  } finally { run.stop(); }
});

it('matches numeric timeline positions for both signs and anchors', () => {
  for (const at of ['<', '>', '+=20', '-=30', 'part-1', 'part-1-=30', 'part-1+=0.5', 30]) {
    const a = harness(), b = harness();
    const run = a.runtime.sequence([[a.element, { x: 100 }, linear], 'part-1', [b.element, { x: 100 }, { ...linear, at }]]);
    const segment = { from: 0, to: 100, duration: 100 };
    const timeline = createTimeline({ clock: 'external', labels: { 'part-1': 100 }, segments: [segment, { ...segment, at }] });
    expect(run.duration).toBe(timeline.totalDuration);
    run.stop();
  }
});

it('resolves relative timeline labels in declaration order without changing compiled starts', () => {
  const timeline = createTimeline({ clock: 'external', labels: { a: 10, b: 'a+=5' },
    segments: [{ from: 0, to: 1, duration: 10, at: 'b-=2' }] });
  timeline.label('b', 'a-=1');
  timeline.seek('b');
  expect([timeline.time, timeline.totalDuration]).toEqual([9, 23]);
});

it('rejects invalid positions before taking over or writing any channel', () => {
  const h = harness(true);
  for (const at of ['later', 'later+=2', '-=101', '+=', '+=NaN', '+=-2', '+=Infinity', '', NaN, -1, Infinity]) {
    expect(() => h.runtime.sequence([[h.element, { x: 100 }, linear], [h.element, { y: 100 }, { ...linear, at }], 'later'])).toThrow(MotionError);
  }
  for (const label of ['', '<', '>', 'a+=2', 'a']) expect(() => sequence(['a', label])).toThrow(MotionError);
  expect(h.effects.length + h.writes.length + h.updates.size).toBe(0);
});

it('resolves scoped selectors and defaults without treating a label as a selector', async () => {
  const h = harness();
  const area = scope({ querySelectorAll(selector: string) { expect(selector).toBe('.card'); return [h.element]; } } as unknown as Element, linear);
  const run = area.sequence([['.card', { x: [0, 100] }], 'next', ['.card', { y: [0, 100] }, { at: 'next-=25' }]]);
  try {
    run.pause(); run.seek(125);
    expect([run.duration, h.x(), h.y()]).toEqual([175, 100, 50]);
  } finally { area.dispose(); }
  expect(await run.finished).toEqual({ status: 'stopped' });
});
