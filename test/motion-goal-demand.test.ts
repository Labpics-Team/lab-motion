import { expect, it, vi } from 'vitest';
import { properties, timing } from '../src/motion/model.js';
import { Run } from '../src/motion/runtime.js';
import { harness } from './fixtures/motion-runtime.js';

const work = vi.hoisted(() => ({ builds: 0 }));
vi.mock('../src/compositor/segmenter.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/compositor/segmenter.js')>();
  return { ...actual,
    buildRestingSpringNodesWithHorizon(...args: Parameters<typeof actual.buildRestingSpringNodesWithHorizon>) {
      const result = actual.buildRestingSpringNodesWithHorizon(...args);
      if (result?.[0]) work.builds++;
      return result;
    },
  };
});

for (const native of [false, true]) it(`repeating a resolved goal keeps its track and skips all new spring curves, native=${native}`, async () => {
  const h = harness(native);
  const options = { spring: { mass: 1, stiffness: 183.91, damping: 25 } };
  const prior = h.runtime.animate(h.element, { x: 300 }, options) as Run;
  const track = [...prior._tracks()][0]!;
  prior.pause(); prior.seek(prior.duration * .375);
  const pose = h.x(), writes = h.writes.length, before = work.builds;
  const same = h.runtime.animate(h.element, { x: 300 }, options) as Run;
  try {
    expect([...same._tracks()][0]).toBe(track);
    expect(work.builds).toBe(before);
    expect(h.x()).toBe(pose);
    expect(h.writes).toHaveLength(writes);
    expect(await prior.finished).toEqual({ status: 'stopped' });
    same.finish();
    expect(await same.finished).toEqual({ status: 'finished' });
    expect(h.x()).toBe(300);
  } finally { same.stop(); prior.stop(); }
});

it('a prepared same-goal fallback materializes if another goal intervenes', async () => {
  const h = harness();
  const options = { spring: { mass: 1, stiffness: 184.93, damping: 27 } };
  const donor = h.runtime.animate(h.element, { x: 320 }, options) as Run;
  donor.seek(donor.duration * .4);
  const captured = [...donor._tracks()][0]!, from = captured._value[0]!, v = captured._velocity[0]!;
  const before = work.builds;
  const drafts = h.runtime._draft(h.element, properties({ x: 320 }), timing(options));
  expect(work.builds).toBe(before);
  const successor = h.runtime.animate(h.element, { x: 777 }, options);
  const beforeAccept = work.builds;
  const run = h.runtime._execute(drafts) as Run;
  try {
    expect([...run._tracks()][0]).not.toBe(captured);
    const seg = [...run._tracks()][0]!._program._segments[0]!;
    expect(seg._from).toEqual([from]); expect(seg._velocity).toEqual([v]);
    // После перехвата есть скорость. Программа сэмплирует её напрямую, без CSS-кривой.
    expect(work.builds).toBe(beforeAccept);
    run.seek(.001);
    expect((h.x() - from) * 1e6).toBeCloseTo(v, 0);
    expect(await successor.finished).toEqual({ status: 'stopped' });
    run.finish(); expect(await run.finished).toEqual({ status: 'finished' });
    expect(h.x()).toBe(320);
  } finally { donor.stop(); successor.stop(); run.stop(); }
});

it('moving same-goal adoption never constructs discarded cold spring curves', async () => {
  const h = harness();
  const targets = Array.from({ length: 16 }, (_, i) => {
    const t = harness(); t.values.set('width', (i + 1) + 'px'); return t;
  });
  const options = { spring: { mass: 1, stiffness: 179.317, damping: 26 } };
  const prior = h.runtime.animate(targets.map(t => t.element), { width: 800 }, options) as Run;
  const old = [...prior._tracks()];
  prior.seek(prior.duration * .125);
  expect(old.every(t => t._velocity[0]! !== 0)).toBe(true);
  const before = work.builds, snapshots = targets.map(t => t.values.get('width'));
  const next = h.runtime.animate(targets.map(t => t.element), { width: 800 }, options) as Run;
  try {
    expect(work.builds).toBe(before);
    expect([...next._tracks()]).toEqual(old);
    expect(targets.map(t => t.values.get('width'))).toEqual(snapshots);
    expect(await prior.finished).toEqual({ status: 'stopped' });
    expect(next.duration).toBe(prior.duration);
    const changed = h.runtime.animate(targets.map(t => t.element), { width: 850 }, options);
    expect(work.builds).toBe(before);
    changed.seek(16);
    expect(targets.every((t, i) => parseFloat(t.values.get('width')!) > parseFloat(snapshots[i]!))).toBe(true);
    changed.finish(); expect(await changed.finished).toEqual({ status: 'finished' });
  } finally { prior.stop(); next.stop(); }
});

for (const native of [false, true]) it(`turning a corner carries velocity on the axis already at its target, native=${native}`, async () => {
  const h = harness(native);
  const first = h.runtime.animate(h.element, { x: 100, y: 0 }, { duration: 100, ease: 'linear' });
  if (native) h.effects[0]!.currentTime = 50;
  h.step(50);
  const x = h.pose('x');
  const turn = h.runtime.animate(h.element, { x, y: 100 }, { spring: { mass: 1, stiffness: 100, damping: 20 } });
  expect(await first.finished).toEqual({ status: 'stopped' });
  h.effects[0]?.complete();
  await Promise.resolve();
  for (const dt of [8, 16, 32, 100, 240]) {
    h.step(50 + dt);
    expect(h.x()).toBeCloseTo(x + dt * Math.exp(-dt / 100), 6);
  }
  const next = h.runtime.animate(h.element, { x: -50, y: 20 }, { spring: { response: 300 } });
  expect(await turn.finished).toEqual({ status: 'stopped' });
  h.step(4000);
  expect(await next.finished).toEqual({ status: 'finished' });
  expect(h.x()).toBe(-50);
  expect(h.renders.size).toBe(0);
});

for (const native of [false, true]) it(`a stream keeps the visible pose and momentum without compiling future frames, native=${native}`, async () => {
  const h = harness(native);
  // Critical damping with ω = 12 makes the exact pose independent of the segment compiler.
  const options = { spring: { mass: 1, stiffness: 144, damping: 24 } };
  const start = (x: number) => h.runtime.animate(h.element, { x }, options) as Run;
  let run = start(50);
  try {
    expect(h.writes).toHaveLength(0);
    const builds = work.builds, effects = h.effects.length;
    if (native) h.effects[0]!.currentTime = 16;
    h.step(16);
    const initial = run, writes = h.writes.length;
    run = start(90);
    expect(await initial.finished).toEqual({ status: 'stopped' });
    // A running effect must publish its pose once before cancellation.
    expect(h.writes).toHaveLength(writes + Number(native));
    expect(h.x()).toBeGreaterThan(0);
    expect(h.x()).toBe([...run._tracks()][0]!._value[0]);
    h.step(32);
    for (let i = 0; i < 48; i++) {
      const old = run;
      const target = i % 3 === 1 ? -i : 100 + i;
      const writes = h.writes.length;
      run = start(target);
      expect(h.writes).toHaveLength(writes);
      const track = [...run._tracks()][0]!;
      const a = track._value[0]! - target, b = track._velocity[0]! + 12 * a;
      expect(h.x()).toBe(track._value[0]);
      expect(await old.finished).toEqual({ status: 'stopped' });
      h.step(48 + 16 * i);
      expect(h.x()).toBeCloseTo(target + (a + b * .016) * Math.exp(-12 * .016), 9);
      expect(track._velocity[0]).toBeCloseTo((b - 12 * (a + b * .016)) * Math.exp(-12 * .016), 9);
    }
    expect(work.builds).toBe(builds);
    expect(h.effects).toHaveLength(effects);
    h.step(10000);
    expect(await run.finished).toEqual({ status: 'finished' });
    expect(h.x()).toBe(147);
    expect(h.renders.size).toBe(0);
  } finally { run.stop(); }
});

it.each([true, false])('builds only the published spring in a burst, authored=%s', async authored => {
  const h = harness(true);
  Object.defineProperty(h.element, 'ownerDocument', { value: {} });
  const before = work.builds;
  const damping = authored ? 25 : 24;
  const runs = Array.from({ length: 40 }, (_, i) =>
    h.runtime.animate(h.element, { x: authored ? [0, 120 + i] : 120 + i }, { spring: { mass: 1, stiffness: 211.5 + i, damping } }));
  expect(work.builds).toBe(before);
  await Promise.resolve();
  expect(work.builds - before).toBe(1);
  expect(h.effects).toHaveLength(1);
  expect(h.effects[0]!.keys[1]!.transform).toContain('159px');
  const last = runs.pop()!;
  expect((await Promise.all(runs.map(run => run.finished))).every(r => r.status === 'stopped')).toBe(true);
  h.effects[0]!.currentTime = 16;
  last.pause();
  expect(h.x()).toBeGreaterThan(0);
  last.finish();
  expect(h.x()).toBe(159);
  expect(await last.finished).toEqual({ status: 'finished' });
});

it('accepted sequence prepares all needed stop buffers before any playback frame', async () => {
  const h = harness();
  const first = { spring: { mass: 1, stiffness: 181.317, damping: 26 } };
  const second = { spring: { mass: 1, stiffness: 191.317, damping: 26 } };
  const before = work.builds;
  const run = h.runtime.sequence([[h.element, { x: 100 }, first], [h.element, { x: 200 }, second]]) as Run;
  try {
    const path = [...run._tracks()][0]!._program;
    expect(path._segments.every(s => Array.isArray(s._artifact) && s._artifact[1] instanceof Float64Array)).toBe(true);
    expect(work.builds - before).toBe(2);
    run.seek(path._segments[1]!._at + 20);
    expect(work.builds - before).toBe(2);
    run.finish(); expect(await run.finished).toEqual({ status: 'finished' });
  } finally { run.stop(); }
});

it('rejected sequence never creates its spring stop buffers', () => {
  const h = harness();
  const opts = { spring: { mass: 1, stiffness: 194.317, damping: 26 } };
  const before = work.builds;
  expect(() => h.runtime.sequence([[h.element, { x: 100 }, opts],
    [h.element, { x: 200 }, { ...opts, at: 1 }]])).toThrow(/Пересечение/);
  expect(work.builds).toBe(before);
  expect(h.writes).toHaveLength(0);
});

it('a terminal track exposed by reentrant host reads cannot be adopted as playable', async () => {
  const h = harness(), other = harness();
  const options = { spring: { mass: 1, stiffness: 196.317, damping: 26 } };
  const prior = h.runtime.animate(h.element, { x: 300 }, options);
  let successor: ReturnType<typeof h.runtime.animate> | undefined;
  const read = other.element.style.getPropertyValue.bind(other.element.style);
  other.element.style.getPropertyValue = key => {
    if (!successor && prior.state === 'stopped')
      successor = h.runtime.animate(h.element, { x: 100 }, options);
    return read(key);
  };
  const terminal = h.runtime.animate([h.element, other.element], { x: 100 }, { ...options, reducedMotion: 'always' });
  try {
    expect(successor?.state).toBe('running');
    expect(terminal.duration).toBe(0);
    expect(successor!.duration).toBeGreaterThan(0);
    successor!.finish();
    expect(await successor!.finished).toEqual({ status: 'finished' });
    expect(h.x()).toBe(100);
  } finally { prior.stop(); terminal.stop(); successor?.stop(); }
});
