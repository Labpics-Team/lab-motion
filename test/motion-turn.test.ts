import { expect, it } from 'vitest';
import { harness } from './fixtures/motion-runtime.js';
import { playhead } from '../src/motion/playhead.js';

const spring = { mass: 1, stiffness: 144, damping: 24 };
function scene() {
  const h = harness(true);
  Object.defineProperty(h.element, 'ownerDocument', { value: {} });
  return { ...h, go: (x: number, y: number) => h.runtime.animate(h.element, { x, y }, { spring }) };
}

for (const before of [true, false]) it(`only the release needs an XY flight, input before paint=${before}`, async () => {
  const h = scene();
  let now = 0;
  h.host.now = () => now;
  let run = h.go(100, 100);
  await Promise.resolve();
  h.effects[0]!.currentTime = 12;
  for (let i = 1; i <= 40; i++) {
    now = 12 * i;
    if (!before) h.step(now);
    const old = run;
    run = h.go(100 + i, 100 + i * 2);
    expect(await old.finished).toEqual({ status: 'stopped' });
    if (before) h.step(now);
    expect(h.effects.length).toBe(1);
    expect(h.x()).toBeGreaterThan(0);
  }
  for (let i = 0; i < 3; i++) h.step(now += 12);
  expect(h.effects).toHaveLength(2);
  expect(h.effects[1]!.keys.length).toBeGreaterThan(2);
  expect(h.renders.size).toBe(0);
  h.effects[1]!.complete();
  expect(await run.finished).toEqual({ status: 'finished' });
  expect([h.x(), h.y()]).toEqual([140, 180]);
});

it('a new spring inherits the instantaneous speed even between the browser stops', async () => {
  const h = scene();
  const first = h.go(200, 200);
  await Promise.resolve();
  h.effects[0]!.currentTime = 71;
  const second = h.runtime.animate(h.element, { x: -80, y: 40 }, { spring: { response: 500 } });
  await Promise.resolve();
  const from = h.x();
  const speed = 200 * 144 * .071 * Math.exp(-12 * .071);
  const w = 4 * Math.PI;
  h.step(16);
  expect(h.x()).toBeCloseTo(-80 + ((from + 80) * (1 + w * .016) + speed * .016) * Math.exp(-w * .016), 8);
  expect(await first.finished).toEqual({ status: 'stopped' });
  second.finish();
});

it('does not keep rebuilding a rejected flight during software playback', async () => {
  const h = scene();
  h.go(100, 100);
  await Promise.resolve();
  h.effects[0]!.currentTime = 100;
  let checks = 0;
  h.host.supports = () => { checks++; return false; };
  const run = h.go(40, 400);
  await Promise.resolve();
  for (let time = 16; time < 500; time += 16) h.step(time);
  expect(checks).toBe(1);
  expect(h.y()).toBeGreaterThan(350);
  h.step(4000);
  expect(await run.finished).toEqual({ status: 'finished' });
  expect(h.renders.size).toBe(0);
});

it('seek, reverse and a new x owner preserve the other axis of a native turn', async () => {
  const h = scene();
  h.go(100, 100);
  await Promise.resolve();
  h.effects[0]!.currentTime = 80;
  const run = playhead(h.go(10, 400));
  await Promise.resolve();
  h.step(16); h.step(32); h.step(48);
  expect(h.effects.at(-1)!.keys.length).toBeGreaterThan(2);
  run.seek(180); run.pause();
  const pose = [h.x(), h.y()];
  expect(pose[1]).toBeGreaterThan(100);
  run.seek(310); run.reverse(); run.play();
  h.step(178);
  [h.x(), h.y()].forEach((n, i) => expect(n).toBeCloseTo(pose[i]!, 8));
  const x = h.runtime.animate(h.element, { x: -80 }, { duration: 200 });
  await Promise.resolve();
  run.finish();
  expect(h.y()).toBe(400);
  expect(await run.finished).toEqual({ status: 'stopped' });
  x.finish();
  expect([h.x(), h.y()]).toEqual([-80, 400]);
  expect(await x.finished).toEqual({ status: 'finished' });
});
