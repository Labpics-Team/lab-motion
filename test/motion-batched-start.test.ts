import { expect, it } from 'vitest';
import { harness } from './fixtures/motion-runtime.js';
import { playhead } from '../src/motion/playhead.js';

it('separate starts read every computed pose before the first CSS write or native launch', async () => {
  const h = harness(true);
  const items = Array.from({ length: 90 }, () => harness(true));
  for (const { element } of items) Object.defineProperty(element, 'ownerDocument', { value: {} });
  const events: string[] = [];
  h.host.styles = element => { events.push('read'); return (element as HTMLElement).style; };
  const runs = items.map(({ element }, i) => {
    const write = element.style.setProperty.bind(element.style), launch = element.animate.bind(element);
    element.style.setProperty = (...args) => { events.push('write'); write(...args); };
    element.animate = (...args) => { events.push('launch'); return launch(...args); };
    return h.runtime.animate(element, { x: 101 + i / 4, opacity: .5 });
  });
  expect(events).toContain('read');
  await Promise.resolve();
  for (const action of ['write', 'launch']) expect(events.indexOf(action)).toBeGreaterThan(events.lastIndexOf('read'));
  expect(new Set(items.map(item => item.effects[0]!.timing.easing)).size).toBe(1);
  runs.forEach(run => run.finish());
  expect(items.map(item => item.x())).toEqual(items.map((_, i) => 101 + i / 4));
  expect(items.every(item => item.effects.every(effect => effect.cancelled))).toBe(true);
});

it('the whole group moves on the first frame, then only the interrupted card turns', async () => {
  const h = harness(true);
  const items = Array.from({ length: 500 }, () => harness(true));
  for (const { element } of items) Object.defineProperty(element, 'ownerDocument', { value: {} });
  const options = { duration: 1000, ease: 'linear' } as const;
  const run = h.runtime.animate(items.map(item => item.element), { x: 100 }, options);
  const step = (t: number) => {
    for (const item of items) for (const effect of item.effects) effect.currentTime = t;
    h.step(t);
  };
  await Promise.resolve();
  step(16);
  expect(items.map(item => item.pose('x'))).toEqual(Array(items.length).fill(1.6));
  const card = items[250]!;
  const turn = h.runtime.animate(card.element, { x: 0 }, options);
  await Promise.resolve();
  step(32);
  expect(card.pose('x')).toBeCloseTo(1.6 * .984, 8);
  expect(items.every(item => item === card || item.pose('x') === 3.2)).toBe(true);
  run.finish(); turn.finish();
  expect(await run.finished).toEqual({ status: 'stopped' });
  expect(await turn.finished).toEqual({ status: 'finished' });
});

it('a short batch schedules its first render before the caller can schedule the next input', async () => {
  const h = harness(true);
  const items = Array.from({ length: 128 }, () => harness(true));
  for (const { element } of items) Object.defineProperty(element, 'ownerDocument', { value: {} });
  const runs = items.map(({ element }, i) => h.runtime.animate(element, { x: 100 + i }, { duration: 400, ease: 'linear' }));
  const scheduled = [...h.renders];
  await Promise.resolve();
  h.host.now = () => 16;
  scheduled.forEach(cb => cb());
  expect(items.map(item => item.pose('x'))).toEqual(items.map((_, i) => (100 + i) * .04));
  for (const run of runs) run.finish();
  expect(h.renders.size).toBe(0);
});

it('separate retargets use the same frame even when preparing the list takes time', async () => {
  const h = harness(true);
  const items = Array.from({ length: 128 }, () => harness(true));
  let time = 0;
  h.host.now = () => time;
  for (const { element } of items) Object.defineProperty(element, 'ownerDocument', { value: {} });
  const go = (x: number) => items.map(({ element }) => {
    const run = h.runtime.animate(element, { x }, { duration: 400, ease: 'linear' });
    time += .04;
    return run;
  });
  go(100);
  await Promise.resolve();
  time = 80;
  h.step(time);
  const runs = go(0);
  await Promise.resolve();
  time = 96;
  h.step(time);
  for (const item of items) expect(item.x()).toBeCloseTo(19.2, 9);
  runs.forEach(run => run.stop());
});

it('only publishes the last pose per property and does not lose synchronous endpoints', async () => {
  const h = harness(true);
  Object.defineProperty(h.element, 'ownerDocument', { value: {} });
  const run = (x: number) => h.runtime.animate(h.element, { x: [x, x + 1] }, { duration: 400 });
  const burst = Array.from({ length: 50 }, (_, i) => run(i));
  await Promise.resolve();
  expect(h.writes).toHaveLength(1);
  expect(h.x()).toBe(49);
  expect(h.effects).toHaveLength(1);
  const pending = run(100);
  const instant = h.runtime.animate(h.element, { x: 200 }, { duration: 0 });
  expect([h.x(), instant.state]).toEqual([200, 'finished']);
  const reduced = h.runtime.animate(h.element, { x: 300 }, { reducedMotion: 'always' });
  expect([h.x(), reduced.state]).toEqual([300, 'finished']);
  expect((await Promise.all([...burst, pending].map(r => r.finished))).every(r => r.status === 'stopped')).toBe(true);
  expect(h.x()).toBe(300);
  expect(h.renders.size).toBe(0);
});

it('a goal that changes every frame stops restarting browser effects', async () => {
  const h = harness(true);
  Object.defineProperty(h.element, 'ownerDocument', { value: {} });
  const start = (x: number) => h.runtime.animate(h.element, { x }, { duration: 1000, ease: 'linear' });
  start(100);
  await Promise.resolve();
  let now = 0, x = 0;
  h.host.now = () => now;
  for (let frame = 1; frame <= 10; frame++) {
    // Input can arrive before the renderer's callback on *every* frame.
    now = frame * 16;
    for (const effect of h.effects) effect.currentTime = 16;
    start(100 + frame);
    await Promise.resolve();
    h.step(now);
    x += (99 + frame - x) * .016;
    expect(h.x()).toBeCloseTo(x, 8);
  }
  expect(h.effects).toHaveLength(1);
  expect(h.renders.size).toBe(1);
});

it('a second turn before paint inherits the displayed pose, not the old native time twice', async () => {
  const h = harness(true);
  Object.defineProperty(h.element, 'ownerDocument', { value: {} });
  const start = (x: number) => h.runtime.animate(h.element, { x }, { duration: 1000, ease: 'linear' });
  const first = start(100);
  await Promise.resolve();
  h.effects[0]!.currentTime = 500;
  const second = playhead(start(0));
  expect(second.time).toBe(0);
  const third = start(200);
  third.pause();
  expect(h.x()).toBe(50);
  third.seek(500);
  expect(h.x()).toBe(125);
  third.finish();
  await Promise.resolve();
  expect(h.x()).toBe(200);
  expect(h.renders.size).toBe(0);
  expect((await Promise.all([first.finished, second.finished, third.finished])).map(r => r.status))
    .toEqual(['stopped', 'stopped', 'finished']);
});
