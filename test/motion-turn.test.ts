import { expect, it } from 'vitest';
import { harness } from './fixtures/motion-runtime.js';
import { playhead } from '../src/motion/playhead.js';

const spring = { mass: 1, stiffness: 144, damping: 24 };
function scene() {
  const h = harness(true);
  Object.defineProperty(h.element, 'ownerDocument', { value: {} });
  return { ...h, go: (x: number, y: number) => h.runtime.animate(h.element, { x, y }, { spring }) };
}

for (const [x, y] of [[20, 180], [-400, 0], [0, -190], [120, -30]] as const)
  it(`a straight spring to (${x}, ${y}) shares a single curve and two poses`, async () => {
    const h = scene();
    const run = h.go(x, y);
    await Promise.resolve();
    try {
      expect(h.effects).toHaveLength(1);
      const { keys, timing } = h.effects[0]!;
      expect(keys).toHaveLength(2);
      expect(timing.easing).toMatch(/^linear\(/);
      expect(timing.duration).toBe(run.duration);
      expect(h.renders.size).toBe(0);
      run.seek(130); run.pause();
      const progress = 1 - (1 + 12 * .13) * Math.exp(-12 * .13);
      expect(h.x()).toBeCloseTo(x * progress, 1);
      expect(h.y()).toBeCloseTo(y * progress, 1);
      expect(h.x() * y).toBeCloseTo(h.y() * x, 8);
    } finally { run.finish(); }
    expect([h.x(), h.y()]).toEqual([x, y]);
    expect(await run.finished).toEqual({ status: 'finished' });
  });

for (const options of [{ spring }, { duration: 500, ease: 'linear' }] as const) {
  it(`native poses keep the exact endpoints and only encode active transforms (${JSON.stringify(options)})`, async () => {
    for (const initial of ['none', 'skewX(15deg)']) {
      const h = scene();
      h.values.set('transform', initial);
      // Reconstructing the second pose as from + (to - from) would lose this endpoint.
      const run = h.runtime.animate(h.element, { x: [240, 1e-15], y: [20, 30] }, options);
      await Promise.resolve();
      try {
        const [from, to] = h.effects[0]!.keys;
        expect(to!.transform).toContain('translate(1e-15px,30px)');
        for (const key of [from, to]) {
          if (initial === 'none') expect(key!.transform).toMatch(/^translate\([^)]+\)$/);
          else expect(key!.transform).toContain('skew(15deg,0deg)');
        }
      } finally { run.finish(); }
    }
  });
}

for (const promoted of [false, true]) it(`a throw can scrub back after the short axis has settled, promoted=${promoted}`, async () => {
  const h = scene();
  h.go(50, 50); await Promise.resolve();
  h.effects[0]!.currentTime = 30;
  const run = playhead(h.runtime.animate(h.element, { x: 40, rotate: 50, y: 800 }, { spring }));
  await Promise.resolve();
  if (promoted) { h.step(16); h.step(32); }
  try {
    run.pause(); run.seek(100);
    const expected = [h.x(), h.y()];
    run.seek(run.duration - 50);
    expect(run.time).toBe(run.duration - 50);
    run.seek(100);
    expect([h.x(), h.y()]).toEqual(expected);
    expect(h.x()).toBeLessThan(40);
  } finally { run.finish(); }
});

it('a short axis does not lose the shared playhead before the other reaches its goal', async () => {
  const h = scene(), run = playhead(h.go(5, 500));
  await Promise.resolve();
  const time = run.duration - 50;
  try {
    h.effects[0]!.currentTime = time;
    expect(run.time).toBe(time);
    run.pause(); run.reverse(); run.play(); h.step(time - 100);
    expect(run.time).toBeCloseTo(100, 8);
    expect(h.x() * 100).toBeCloseTo(h.y(), 6);
  } finally { run.finish(); }
  expect(await run.finished).toEqual({ status: 'finished' });
});

it('an axis shared across cards follows each card’s own clock and the scene ends on time', async () => {
  const a = scene(), b = scene();
  b.values.set('transform', 'translateY(195px)');
  const items = [a.element, b.element];
  const run = a.runtime.animate(items, { x: 30, y: 200 }, { spring });
  await Promise.resolve();
  const long = a.effects[0]!, short = b.effects[0]!;
  expect(long.timing.duration).toBe(run.duration);
  expect(Number(short.timing.duration)).toBeLessThan(run.duration);
  expect(short.keys[0]!.transform).toContain('195px');
  short.complete(); await Promise.resolve();
  expect([b.x(), b.y()]).toEqual([30, 200]);
  expect(run.state).toBe('running');
  run.finish();
  const sceneRun = a.runtime.sequence([[items, { x: 0, y: 0 }, { spring }], [a.element, { width: 80 }, { duration: 200 }]]);
  await Promise.resolve();
  const { duration, endDelay } = a.effects[1]!.timing;
  expect(Number(duration) + endDelay!).toBeCloseTo(sceneRun.duration, 9);
  sceneRun.finish(); expect(await sceneRun.finished).toEqual({ status: 'finished' });
});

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

it('a one-axis reversal needs only two native poses and carries its release speed', async () => {
  const h = scene();
  const lead = h.runtime.animate(h.element, { x: [0, 240] }, { duration: 480, ease: 'linear' });
  await Promise.resolve();
  h.effects[0]!.currentTime = 160;
  const run = h.runtime.animate(h.element, { x: -100 }, { spring });
  await Promise.resolve();
  h.step(16); h.step(32);
  const effect = h.effects[1]!;
  expect(effect.keys).toHaveLength(2);
  expect(effect.timing.easing).toMatch(/^linear\(/);
  effect.currentTime = 50; run.pause();
  expect(h.x()).toBeCloseTo(-100 + (180 * 1.6 + 25) * Math.exp(-.6), 1);
  expect((await lead.finished).status).toBe('stopped');
  run.finish(); expect(h.x()).toBe(-100);
});

it('returning along a diagonal does not turn floating point noise into a curved path', async () => {
  for (let i = 1; i <= 48; i++) {
    const h = scene(), x = 144.34 + i, y = 36.7 - i;
    h.go(x, y); await Promise.resolve();
    h.effects[0]!.currentTime = 112.7 + i;
    const run = h.go(0, 0);
    await Promise.resolve();
    h.step(16); h.step(32);
    try {
      expect(h.effects[1]!.keys, `x=${x} y=${y}`).toHaveLength(2);
      run.seek(100); run.pause();
      expect(h.x() / h.y()).toBeCloseTo(x / y, 10);
    } finally { run.finish(); }
  }
});

for (const dx of [0, 1e-7, -80]) it(`a straight throw keeps both axes on a single easing, dx=${dx}`, async () => {
  const h = scene();
  const lead = h.runtime.animate(h.element, { x: [0, 240], y: [0, -120] }, { duration: 480, ease: 'linear' });
  await Promise.resolve();
  h.effects[0]!.currentTime = 160;
  const run = h.go(80 + dx, -40 - dx / 2);
  await Promise.resolve();
  h.step(16); h.step(32);
  try {
    const effect = h.effects[1]!;
    expect(effect.keys).toHaveLength(2);
    expect(effect.timing.easing).toMatch(/^linear\(/);
    effect.currentTime = 60; run.pause();
    const decay = Math.exp(-.72);
    expect(h.x()).toBeCloseTo(80 + dx * (1 - 1.72 * decay) + 30 * decay, 1);
    expect(h.y()).toBeCloseTo(-h.x() / 2, 9);
    expect(await lead.finished).toEqual({ status: 'stopped' });
  } finally { run.finish(); }
  expect([h.x(), h.y()]).toEqual([80 + dx, -40 - dx / 2]);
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
