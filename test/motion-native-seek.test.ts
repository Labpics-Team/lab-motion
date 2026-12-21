import { expect, it, vi } from 'vitest';
import { playhead } from '../src/motion/playhead.js';
import { harness } from './fixtures/motion-runtime.js';

it('whole-surface seek retains one native effect and one finished subscription', async () => {
  const h = harness(true);
  const run = playhead(h.runtime.animate(h.element, { x: [0, 100], y: [0, 200] }, { duration: 1000, delay: 100, ease: 'linear' }));
  const effect = h.effects[0]!;
  const subscription = vi.spyOn(effect.finished, 'then');
  const writes = h.writes.length;
  const clock = vi.spyOn(h.host, 'now');
  for (const time of [50, 300, 900, 200]) {
    clock.mockClear();
    run.seek(time);
    expect(clock).not.toHaveBeenCalled();
    expect(h.writes).toHaveLength(writes);
    expect(h.effects).toHaveLength(1);
    expect(effect.cancelled).toBe(false);
    expect(effect.currentTime).toBe(time);
    expect(run.time).toBe(time);
    expect(h.pose('x')).toBeCloseTo(Math.max(0, time - 100) / 10);
    expect(h.pose('y')).toBeCloseTo(Math.max(0, time - 100) / 5);
    expect(h.updates.size + h.renders.size).toBe(0);
  }
  expect(subscription).not.toHaveBeenCalled();
  effect.complete();
  expect(await run.finished).toEqual({ status: 'finished' });
  expect(h.x()).toBe(100);
  expect(h.y()).toBe(200);
  expect(effect.cancelled).toBe(true);
});

it('partial seek detaches the shared effect without seeking its other owner', async () => {
  const h = harness(true);
  const old = playhead(h.runtime.animate(h.element, { x: 100, y: 200 }, { duration: 1000, ease: 'linear' }));
  const effect = h.effects[0]!;
  old.seek(200);
  const x = playhead(h.runtime.animate(h.element, { x: 100 }, { duration: 1000, ease: 'linear' }));
  x.seek(500);
  expect(effect.cancelled).toBe(true);
  expect(h.x()).toBe(50);
  expect(h.y()).toBe(40);
  effect.complete();
  h.step(100);
  expect(h.x()).toBeCloseTo(60);
  expect(h.y()).toBeCloseTo(60);
  old.stop(); x.finish();
  expect(await old.finished).toEqual({ status: 'stopped' });
  expect(await x.finished).toEqual({ status: 'finished' });
});

it('after finishing one JS axis, native resumes the other from its next painted frame', async () => {
  const h = harness(true);
  let now = 0;
  h.host.now = () => now;
  const options = { duration: 1000, ease: 'linear' } as const;
  const both = h.runtime.animate(h.element, { x: 100, y: 200 }, options);
  h.effects[0]!.currentTime = 200;
  const x = h.runtime.animate(h.element, { x: 100 }, options);
  x.pause();
  expect(h.effects[0]!.cancelled).toBe(true);
  h.step(now = 250);
  const y = h.y();
  now = 281;
  x.finish();
  expect(h.x()).toBe(100);
  expect(h.y()).toBe(y);
  expect(h.effects).toHaveLength(1);
  expect(await x.finished).toEqual({ status: 'finished' });
  h.step(now = 300);
  const effect = h.effects[1]!;
  expect(effect.currentTime).toBe(500);
  expect(h.y()).toBe(100);
  expect(h.pose('y')).toBe(100);
  effect.complete();
  expect(await both.finished).toEqual({ status: 'stopped' });
  expect(h.y()).toBe(200);
});

it('axes join native only after their aligned phases have been painted', async () => {
  const h = harness(true);
  let now = 0;
  h.host.now = () => now;
  const options = { duration: 1000, ease: 'linear' } as const;
  const x = playhead(h.runtime.animate(h.element, { x: 100 }, options));
  const old = h.effects[0]!;
  old.currentTime = now = 200;
  const y = playhead(h.runtime.animate(h.element, { y: 200 }, options));
  expect(old.cancelled).toBe(true);
  h.step(now = 250);
  now = 280;
  x.seek(y.time!);
  expect(h.x()).toBe(8);
  expect(h.y()).toBe(10); // Y remains exactly where its previous frame put it.
  expect(h.effects).toHaveLength(1);
  h.step(now = 300);
  expect(h.effects).toHaveLength(2);
  const shared = h.effects[1]!;
  expect(shared.currentTime).toBe(100);
  expect([h.x(), h.y(), h.pose('x'), h.pose('y')]).toEqual([10, 20, 10, 20]);
  shared.currentTime = 500;
  expect([h.pose('x'), h.pose('y')]).toEqual([50, 100]);
  shared.complete();
  expect(await Promise.all([x.finished, y.finished])).toEqual([{ status: 'finished' }, { status: 'finished' }]);
});

it('a failed deferred promotion does not revoke a successor accepted during cancel', async () => {
  const h = harness(true);
  let now = 0;
  h.host.now = () => now;
  const options = { duration: 1000, ease: 'linear' } as const;
  const old = h.runtime.animate(h.element, { x: 100, y: 200 }, options);
  h.effects[0]!.currentTime = 200;
  const x = h.runtime.animate(h.element, { x: 100 }, options);
  x.pause(); h.step(now = 250); now = 281; x.finish();
  expect(h.effects).toHaveLength(1);
  expect(h.y()).toBe(90);
  let successor: ReturnType<typeof h.runtime.animate> | undefined;
  const animate = h.element.animate.bind(h.element);
  h.element.animate = (keys, timing) => {
    const animation = animate(keys, timing);
    const effect = h.effects.at(-1)!;
    Object.defineProperty(effect, 'finished', { value: undefined });
    effect.cancel = () => {
      effect.cancelled = true;
      successor = h.runtime.animate(h.element, { y: 300 }, { duration: 1000, ease: p => p });
      expect(h.y()).toBe(100);
      expect(successor.state).toBe('running');
    };
    return animation;
  };
  h.step(now = 300);
  await expect(old.finished).rejects.toThrow('Нет Animation.finished');
  expect(successor?.state).toBe('running');
  h.step(now = 400);
  expect(h.y()).toBeCloseTo(120); // Its first new frame starts from the committed Y=100.
  successor?.finish();
  expect(await successor?.finished).toEqual({ status: 'finished' });
  expect(h.y()).toBe(300);
});

it('native phase is absolute even after a sample beyond the duration', async () => {
  const h = harness(true);
  const run = playhead(h.runtime.animate(h.element, { x: 100 }, { duration: 1000, ease: 'linear' }));
  const effect = h.effects[0]!;
  effect.currentTime = 1200;
  const successor = playhead(h.runtime.animate(h.element, { x: 100 }, { duration: 1000, ease: 'linear' }));
  expect(await run.finished).toEqual({ status: 'stopped' });
  effect.currentTime = 900;
  expect(successor.time).toBe(900);
  successor.pause();
  expect(h.x()).toBeCloseTo(90);
  successor.finish();
  expect(await successor.finished).toEqual({ status: 'finished' });
});

it('terminal seek commits and removes the native effect', async () => {
  const h = harness(true);
  const run = playhead(h.runtime.animate(h.element, { x: [0, 100] }, { duration: 1000, ease: 'linear' }));
  run.seek(1000);
  expect(await run.finished).toEqual({ status: 'finished' });
  expect(h.x()).toBe(100);
  expect(h.effects).toHaveLength(1);
  expect(h.effects[0]!.cancelled).toBe(true);
  expect(h.updates.size + h.renders.size).toBe(0);
});

it('seek hands off mismatched rate and externally paused effects; reverse remains JS', () => {
  const h = harness(true);
  const run = playhead(h.runtime.animate(h.element, { x: [0, 100] }, { duration: 1000, ease: 'linear' }));
  const effect = h.effects[0]!;
  effect.playbackRate = 2;
  run.seek(250);
  expect(effect.cancelled).toBe(true);
  expect(h.x()).toBe(25);
  const next = h.effects[1]!;
  next.pause();
  run.seek(500);
  expect(next.cancelled).toBe(true);
  expect(h.x()).toBe(50);
  run.reverse();
  run.seek(750);
  expect(h.x()).toBe(75);
  expect(h.effects.every(effect => effect.cancelled)).toBe(true);
  run.stop();
});

it('renewed native finished promise cannot settle a rewound run', async () => {
  const h = harness(true);
  const run = playhead(h.runtime.animate(h.element, { x: [0, 100] }, { duration: 1000, ease: 'linear' }));
  const effect = h.effects[0]!;
  const old = effect.finished;
  effect.complete();
  effect.currentTime = 100;
  run.seek(200);
  await old;
  expect(effect.cancelled).toBe(true);
  expect(h.x()).toBe(20);
  h.effects[1]!.complete();
  expect(await run.finished).toEqual({ status: 'finished' });
});

it('layout resumes from the seek instant, not after earlier native writes', () => {
  const h = harness(true);
  let clock = 0;
  h.host.now = () => clock;
  const run = h.runtime.animate(h.element, { x: [0, 1000], width: [0, 1000] },
    { duration: 1000, ease: 'linear' });
  const effect = h.effects[0]!, current = Object.getOwnPropertyDescriptor(effect, 'currentTime')!;
  Object.defineProperty(effect, 'currentTime', { ...current, set(value) { clock += 8; current.set!.call(this, value); } });
  clock = 100;
  run.seek(500);
  expect(h.pose('x')).toBe(500);
  expect(h.values.get('width')).toBe('500px');
  clock = 125;
  h.step(clock);
  expect(h.values.get('width')).toBe('525px');
  run.stop();
});
