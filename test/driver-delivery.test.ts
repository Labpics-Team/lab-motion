import { expect, it } from 'vitest';
import { createDriver } from '../src/driver.js';
import { FIXED_DT_S, MAX_FRAMES } from '../src/internal/constants.js';

const options = { from: 0, to: 1, spring: { mass: 1, stiffness: 100, damping: 20 } };

function clock() {
  const frames: Array<(ts?: number) => void> = [];
  return {
    frames,
    requestFrame: (cb: (ts?: number) => void) => frames.push(cb),
    step: (ts?: number) => frames.shift()!(ts),
  };
}

it('cancel inside onStep freezes this frame without delivering it twice', async () => {
  const c = clock();
  const values: number[] = [];
  const d = createDriver({ ...options, requestFrame: c.requestFrame, onStep(value) {
    values.push(value);
    d.cancel();
  } });
  c.step();
  await d;
  expect(values).toEqual([d.progress]);
  expect(d.velocity).toBe(0);
  expect(c.frames).toHaveLength(0);
});

it.each(['frame', 'seek', 'complete', 'cancel inside frame'])(
  'reports onStep failure through await and stops delivery: %s', async action => {
    const c = clock();
    const error = new Error('render failed');
    let calls = 0;
    const d = createDriver({ ...options, requestFrame: c.requestFrame, onStep() {
      calls++;
      if (action === 'cancel inside frame') d.cancel();
      throw error;
    } });
    if (action === 'seek') d.seek(0.1);
    else if (action === 'complete') d.complete();
    else c.step();
    await expect(Promise.resolve(d)).rejects.toBe(error);
    d.complete();
    for (const frame of c.frames.splice(0)) frame();
    expect(calls).toBe(1);
    expect(d.velocity).toBe(0);
  });

it('rejects a failed frame request even if the scheduler kept the callback', async () => {
  const c = clock();
  const error = new Error('clock failed');
  const values: number[] = [];
  let requests = 0;
  const d = createDriver({ ...options, onStep: value => values.push(value), requestFrame(cb) {
    c.requestFrame(cb);
    if (++requests > 1) throw error;
    return 1;
  } });
  c.step();
  await expect(Promise.resolve(d)).rejects.toBe(error);
  c.step();
  expect(values).toHaveLength(1);
  expect(d.velocity).toBe(0);
});

it('bad clock samples cannot end a run or poison the next delta', () => {
  const c = clock();
  const values: number[] = [];
  const d = createDriver({ ...options, requestFrame: c.requestFrame, onStep: value => values.push(value) });
  for (const ts of [1000, Infinity, -Infinity, NaN, 0, 1020]) c.step(ts);
  expect(d.time).toBeCloseTo(5 * FIXED_DT_S + 0.02, 14);
  expect(values).toHaveLength(6);
  expect(values.at(-1)).toBe(d.progress);
  d.cancel();
});

it('a reversal starts a fresh forward pass instead of snapping after old frames', () => {
  const c = clock();
  const d = createDriver({ ...options, requestFrame: c.requestFrame, initialTimeScale: 0.001, onStep() {} });
  for (let i = 1; i < MAX_FRAMES; i++) c.step();
  const before = d.progress;
  d.reverse();
  c.step();
  expect(d.progress).toBeLessThan(before);
  d.reverse();
  c.step();
  expect(d.progress).toBeCloseTo(before, 14);
  d.cancel();
});
