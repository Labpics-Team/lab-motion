import { expect, it } from 'vitest';
import { harness } from './fixtures/motion-runtime.js';
import { solveSpring } from '../src/internal/solver.js';

it('runs an authored multi-keyframe path natively and replays the exact pose on pause', async () => {
  const h = harness(true);
  const run = h.runtime.animate(h.element, { x: [0, 100, -50], y: [20, 0, 60], opacity: [0, .7, 1] },
    { duration: 1000, delay: 80, ease: 'linear', times: [0, .25, 1] });
  try {
    await Promise.resolve();
    expect(h.effects).toHaveLength(2);
    expect(h.renders.size + h.updates.size).toBe(0);
    const [transform, opacity] = h.effects;
    expect(transform!.keys.map(key => key.offset)).toEqual([0, .25, 1]);
    expect(transform!.keys.map(key => key.easing)).toEqual(['linear', 'linear', 'linear']);
    expect(transform!.keys.map(key => key.transform)).toEqual([
      'translate(0px,20px)', 'translate(100px,0px)', 'translate(-50px,60px)',
    ]);
    expect(transform!.timing).toMatchObject({ delay: 80, duration: 1000, endDelay: 0, easing: 'linear', fill: 'both' });
    expect(opacity!.keys.map(key => key.opacity)).toEqual([0, .7, 1]);
    expect(opacity!.keys.map(key => key.offset)).toEqual([0, .25, 1]);
    expect(opacity!.timing).toMatchObject({ delay: 80, duration: 1000, endDelay: 0, easing: 'linear', fill: 'both' });

    run.seek(580);
    run.pause();
    expect(h.x()).toBe(50);
    expect(h.y()).toBe(20);
    expect(Number(h.values.get('opacity'))).toBeCloseTo(0.8, 12);
    expect(transform!.cancelled && opacity!.cancelled).toBe(true);

    run.play();
    expect(h.effects).toHaveLength(4);
    expect(h.effects[2]!.currentTime).toBe(580);
    run.finish();
    expect(h.x()).toBe(-50);
    expect(h.y()).toBe(60);
    expect(h.values.get('opacity')).toBe('1');
    expect(await run.finished).toEqual({ status: 'finished' });
    expect(h.renders.size + h.updates.size).toBe(0);
  } finally { run.stop(); }
});

it('keeps sequence gaps in one native effect and holds the pose between steps', async () => {
  const h = harness(true);
  const run = h.runtime.sequence([
    [h.element, { x: [0, 100] }, { duration: 250, ease: 'linear' }],
    [h.element, { x: -50 }, { at: 400, duration: 750, ease: 'linear' }],
  ], { delay: 80 });
  try {
    await Promise.resolve();
    expect(h.effects).toHaveLength(1);
    const effect = h.effects[0]!;
    const duration = Number(effect.timing.duration);
    expect(duration).toBe(1150);
    expect(effect.timing).toMatchObject({ delay: 80, endDelay: 0, easing: 'linear' });
    expect(effect.keys).toHaveLength(4);
    expect(effect.keys.map(key => key.offset! * duration)).toEqual([0, 250, 400, 1150]);
    expect(effect.keys.map(key => key.transform)).toEqual([
      'translate(0px,0px)', 'translate(100px,0px)', 'translate(100px,0px)', 'translate(-50px,0px)',
    ]);
    expect(effect.keys.map(key => key.easing)).toEqual(['linear', 'linear', 'linear', 'linear']);
    expect(h.renders.size).toBe(0);

    run.seek(400); run.pause();
    expect(h.x()).toBe(100);
    run.seek(855); run.pause();
    expect(h.x()).toBe(25);
  } finally { run.stop(); }
});

it('falls back to JS for mixed ownership without losing the previous axis pose', async () => {
  const h = harness(true);
  const run = h.runtime.sequence([
    [h.element, { x: [0, 100], y: [0, 60] }, { duration: 200, ease: 'linear' }],
    [h.element, { x: -50, y: -30 }, { at: 400, duration: 600, ease: 'linear' }],
  ]);
  try {
    await Promise.resolve();
    expect(h.effects).toHaveLength(1);
    run.seek(580); run.pause();
    expect([h.x(), h.y()]).toEqual([55, 33]);

    const next = h.runtime.animate(h.element, { x: 150 }, { duration: 300, ease: 'linear' });
    expect(h.effects[0]!.cancelled).toBe(true);
    expect(h.effects).toHaveLength(1);
    expect(h.renders.size).toBe(1);
    next.pause();
    expect([h.x(), h.y()]).toEqual([55, 33]);
    expect(h.renders.size).toBe(0);
    next.finish();
    expect([h.x(), h.y()]).toEqual([150, 33]);
    run.finish();
    expect([h.x(), h.y()]).toEqual([150, -30]);
    expect(await next.finished).toEqual({ status: 'finished' });
  } finally { run.stop(); }
});

it('keeps differing per-axis segment timing on the JS timeline', async () => {
  const h = harness(true);
  const run = h.runtime.sequence([
    [h.element, { x: 100, y: [0, 60, 0] }, { duration: 600, ease: 'linear' }],
  ]);
  try {
    await Promise.resolve();
    expect(h.effects).toHaveLength(0);
    expect(h.renders.size).toBe(1);
    run.seek(300);
    expect([h.x(), h.y()]).toEqual([50, 60]);
    run.seek(450);
    expect([h.x(), h.y()]).toEqual([75, 30]);
  } finally { run.stop(); }
});

it('falls back when any opacity keyframe leaves [0, 1]', async () => {
  const h = harness(true);
  const run = h.runtime.animate(h.element, { opacity: [0, 1.2] }, { duration: 300, ease: 'linear' });
  try {
    await Promise.resolve();
    expect(h.effects).toHaveLength(0);
    expect(h.renders.size).toBe(1);
    run.seek(150);
    expect(h.values.get('opacity')).toBe('0.6');
  } finally { run.stop(); }
});

it('selects each spring flight per segment in a multi-step sequence', async () => {
  const first = { mass: 1, stiffness: 100, damping: 20 };
  const second = { mass: 1, stiffness: 300, damping: 10 };
  const h = harness(true);
  const at = 1_000_000;
  const run = h.runtime.sequence([
    [h.element, { x: 100 }, { spring: first }],
    [h.element, { x: -50 }, { spring: second, at }],
  ]);
  try {
    await Promise.resolve();
    expect(h.effects).toHaveLength(1);
    const effect = h.effects[0]!;
    expect(effect.keys).toHaveLength(4);
    expect(effect.keys[0]!.easing).toMatch(/^linear\(/);
    expect(effect.keys[2]!.easing).toMatch(/^linear\(/);
    expect(effect.keys[1]!.easing).toBe('linear');
    expect(effect.keys[3]!.easing).toBe('linear');
    const duration = Number(effect.timing.duration);
    expect(effect.keys[2]!.offset! * duration).toBe(at);

    const t = 0.05;
    const expected = 100 - 150 * solveSpring(second, t, 0).value;
    const wrong = 100 - 150 * solveSpring(first, t, 0).value;
    run.seek(at + 50); run.pause();
    expect(Math.abs(h.x() - expected)).toBeLessThan(0.5);
    expect(Math.abs(h.x() - wrong)).toBeGreaterThan(5);
  } finally { run.stop(); }
});
