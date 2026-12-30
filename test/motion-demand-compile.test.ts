import { expect, it, vi } from 'vitest';
import { buildSpringNodesWithHorizon } from '../src/compositor/segmenter.js';
import { timing } from '../src/motion/model.js';
import { program, sample, materialize } from '../src/motion/program.js';
import { harness } from './fixtures/motion-runtime.js';

const work = vi.hoisted(() => ({ builds: 0 }));
vi.mock('../src/compositor/segmenter.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/compositor/segmenter.js')>();
  return { ...actual, springStep(...args: Parameters<typeof actual.springStep>) {
    if (args[2] === 0 && args[3] === 0) work.builds++;
    return actual.springStep(...args);
  } };
});
const spring = { mass: 1, stiffness: 173, damping: 26 };

it('cold playable spring actually builds a curve while terminal projection does not', () => {
  const before = work.builds;
  const clock = timing({ spring: { mass: 1, stiffness: 123.456, damping: 20 } });
  const from = { _coordinates: [0], _unit: 'px' };
  program('width', from, [17], false, clock, []);
  expect(work.builds).toBe(before);
  materialize(program('width', from, [17], false, clock, [])._segments[0]!);
  expect(work.builds).toBe(before + 1);
});

it('the same eight spring profiles serve starts and throws, without keeping evicted profiles', () => {
  const flight = (i: number, speed = 0) => materialize(program('x', { _coordinates: [0], _unit: '' }, [80],
    false, timing({ spring: { ...spring, stiffness: 152.1 + i / 100 } }), [speed])._segments[0]!);
  const stored = Array.from({ length: 8 }, (_, i) => flight(i));
  const builds = work.builds;
  for (let i = 0; i < stored.length; i++) {
    expect(stored[i]).toBeDefined();
    expect(flight(i, 120)).toBe(stored[i]);
  }
  expect(work.builds).toBe(builds);
  flight(8);
  expect(flight(0)).not.toBe(stored[0]);
  expect(work.builds).toBe(builds + 2);
});

it('terminal projection preserves the exact validated horizon without building or caching stops', () => {
  for (const physics of [spring, { mass: 1, stiffness: 100, damping: 20 }, { mass: 1, stiffness: 100, damping: 60 }])
    for (const to of [0, 1, 500, 1e9]) for (const v of [-400, 0, 400]) {
      const clock = timing({ spring: physics, delay: 75 });
      const from = { _coordinates: [0], _unit: 'px' };
      const before = work.builds;
      const terminal = program('width', from, [to], false, clock, [v], 17);
      const value: number[] = [], velocity: number[] = [];
      sample(terminal, terminal._duration, value, velocity);
      expect(work.builds).toBe(before);
      expect(value).toEqual([to]); expect(velocity).toEqual([0]);
      const normal = program('width', from, [to], false, clock, [v], 17);
      materialize(normal._segments[0]!);
      expect(Object.is(terminal._duration, normal._duration)).toBe(true);
    }
});

it.each(['always', 'system'] as const)('reduced %s never constructs a spring curve and completes synchronously', async mode => {
  const hosts = Array.from({ length: 64 }, () => harness(true));
  const h = hosts[0]!;
  if (mode === 'system') h.host.reduced = () => true;
  for (let i = 0; i < hosts.length; i++) hosts[i]!.values.set('width', i + 'px');
  const before = { ...work };
  const run = h.runtime.animate(hosts.map(x => x.element), { width: 432 }, { spring,
    ...(mode === 'always' ? { reducedMotion: 'always' as const } : {}) });
  expect(run.state).toBe('finished'); expect(run.duration).toBe(0);
  expect(await run.finished).toEqual({ status: 'finished' });
  expect(work.builds).toBe(before.builds);
  for (const target of hosts) {
    expect(target.values.get('width')).toBe('432px');
    expect(target.effects).toHaveLength(0);
  }
  expect(h.updates.size + h.renders.size).toBe(0);
});

it('globally reduced sequence validates actual spring step boundaries without materializing them', async () => {
  const h = harness();
  const first = { spring: { ...spring, stiffness: 191 } };
  const second = { spring: { ...spring, stiffness: 177 } };
  const duration = (k: typeof spring, distance: number) => buildSpringNodesWithHorizon(k, 0, .05 / distance)[1] * 1000;
  const boundary = duration(first.spring, 300) + duration(second.spring, 200);
  const before = work.builds;
  const play = (at: number) => h.runtime.sequence([
    [h.element, { x: [0, 300] }, first],
    [h.element, { x: 500 }, second],
    [h.element, { x: 600 }, { duration: 100, at }],
  ], { reducedMotion: 'always' });
  expect(() => play(boundary - .001)).toThrow(/Пересечение/);
  const run = play(boundary);
  expect(await run.finished).toEqual({ status: 'finished' }); expect(run.duration).toBe(0);
  expect(h.x()).toBe(600); expect(work.builds).toBe(before);
  expect(() => h.runtime.animate(h.element, { x: 100 }, { ...first, delay: Number.MAX_VALUE, reducedMotion: 'always' })).toThrow(/Непредставимая/);
  expect(h.x()).toBe(600);
});

it('a reduced first step in a playable JS sequence still follows its spring without CSS stops', () => {
  const h = harness();
  const physics = { ...spring, stiffness: 193 };
  const reference = program('width', { _coordinates: [0], _unit: 'px' }, [100], false, timing({ spring: physics }), []);
  const run = h.runtime.sequence([[h.element, { width: [0, 100] }, { spring: physics, reducedMotion: 'always' }], [h.element, { width: 200 }, { duration: 100, ease: 'linear' }]]);
  try {
    const t = reference._duration * .375, value: number[] = [], velocity: number[] = [];
    sample(reference, t, value, velocity);
    run.seek(t);
    expect(h.values.get('width')).toBe(value[0] + 'px');
  } finally { run.stop(); }
});

it.each(['reduced', 'missing', 'unsupported'])('layout commits once without a spring curve for %s transitions', async mode => {
  const { layout } = await import('../src/motion/layout.js');
  const h = harness();
  const root = Object.assign(h.element, {
    ownerDocument: {
      defaultView: { matchMedia: () => ({ matches: mode === 'reduced' }), CSS: { supports: () => mode !== 'unsupported' } },
      startViewTransition: mode === 'missing' ? undefined : vi.fn(),
    },
    getBoundingClientRect: () => ({ width: 10, height: 10 }),
  });
  Object.assign(root.style, { getPropertyPriority: () => '' });
  const before = { ...work };
  const mutate = vi.fn();
  const run = layout(root, mutate, { spring: { ...spring, stiffness: 187.75 } });
  expect(run.duration === 0).toBe(mode === 'reduced');
  expect(await run.finished).toEqual({ status: 'finished' });
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(work.builds).toBe(before.builds);
});

it('sequence snapshots system motion preference once for the entire operation', async () => {
  const h = harness();
  let reads = 0;
  h.host.reduced = () => ++reads === 1;
  const before = { ...work };
  const opts = { spring };
  const run = h.runtime.sequence([[h.element, { x: 101 }, opts], [h.element, { x: 302 }, opts]]);
  expect(reads).toBe(1);
  expect(run.duration).toBe(0);
  expect(await run.finished).toEqual({ status: 'finished' });
  expect(h.x()).toBe(302);
  expect(work.builds).toBe(before.builds);
});
