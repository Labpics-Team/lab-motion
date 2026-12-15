import { createRequire } from 'node:module';
import { expect, test } from './fixtures/harness';

test('running native seek keeps the same effects, pose, and finished lifecycle', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('div');
    root.innerHTML = '<div></div>'.repeat(12);
    document.body.append(root);
    const targets = [...root.children];
    const run = playhead(animate(targets, { x: [0, 100], opacity: [0, 1] }, { duration: 1000, delay: 100, ease: 'linear' }));
    const effects = targets.flatMap(el => el.getAnimations());
    try {
      await Promise.all(effects.map(effect => effect.ready));
      const samples = [];
      for (const time of [50, 300, 900, 200]) {
        run.seek(time);
        const current = targets.flatMap(el => el.getAnimations());
        const expected = Math.max(0, time - 100) / 1000;
        const error = Math.max(...targets.map(el => {
          const css = getComputedStyle(el);
          return Math.max(Math.abs(new DOMMatrixReadOnly(css.transform).m41 - expected * 100), Math.abs(Number(css.opacity) - expected) * 100);
        }));
        samples.push({ same: current.length === effects.length && current.every(effect => effects.includes(effect)), error });
      }
      run.seek(1100);
      const outcome = await run.finished;
      return { initial: effects.length, samples, outcome, remaining: targets.flatMap(el => el.getAnimations()).length,
        final: targets.every(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41 === 100 && Number(getComputedStyle(el).opacity) === 1) };
    } finally { run.stop(); root.remove(); }
  });
  expect(result.initial).toBe(24);
  for (const sample of result.samples) {
    expect(sample.same).toBe(true);
    expect(sample.error).toBeLessThan(0.2);
  }
  expect(result.outcome).toEqual({ status: 'finished' });
  expect(result.remaining).toBe(0);
  expect(result.final).toBe(true);
});

test('backward seek paints the new position and opacity on every row', async ({ page }) => {
  const { PNG } = createRequire(import.meta.url)('pngjs');
  const run = await page.evaluateHandle(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const strip = document.createElement('div');
    strip.style.cssText = 'position:fixed;inset:0;background:black';
    strip.innerHTML = '<div style="background:red;width:16px;height:4px"></div>'.repeat(100);
    document.body.append(strip);
    // Keep playback live. At 0.1 px/s even the test timeout allows only 3 px of drift.
    const playback = animate([...strip.children], { x: [0, 100], opacity: [0, 1] }, { duration: 1_000_000, ease: 'linear' });
    await Promise.all(document.getAnimations().map(effect => effect.ready));
    return playback;
  });
  const clip = { x: 0, y: 0, width: 116, height: 400 };
  try {
    for (const [x, empty] of [[80, 20], [20, 80]] as const) {
      await run.evaluate((playback, x) => playback.seek(playback.duration * x / 100), x);
      const { data, width, height } = PNG.sync.read(await page.screenshot({ clip, scale: 'css', animations: 'allow' }));
      expect([width, height]).toEqual([clip.width, clip.height]);
      const missed = [];
      for (let y = 2; y < height; y += 4) {
        const red = (start: number): number => data[(y * width + start + 8) * 4];
        const bar = red(x), background = red(empty);
        if (!(Math.abs(bar - 255 * x / 100) < 10 && background === 0)) missed.push({ y, bar, background });
      }
      expect(missed, `painted rows after seek to ${x}%`).toEqual([]);
    }
  } finally {
    await run.evaluate(playback => playback.stop());
    await run.dispose();
  }
});

test('seek while play and rate changes are pending preserves the owned effect and rate', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div');
    document.body.append(el);
    const run = animate(el, { x: [0, 100] }, { duration: 1000, ease: 'linear' });
    const effect = el.getAnimations()[0]!;
    try {
      effect.updatePlaybackRate(2);
      const issued = document.timeline.currentTime;
      run.seek(250);
      const sought = Number(effect.currentTime);
      await effect.ready;
      // The document clock may advance before ready resolves.
      const now = document.timeline.currentTime;
      if (typeof issued !== 'number' || typeof now !== 'number') throw new Error('Expected an active document timeline');
      return {
        same: el.getAnimations()[0] === effect, rate: effect.playbackRate, state: effect.playState,
        sought, elapsed: now - issued, time: Number(effect.currentTime),
      };
    } finally { run.stop(); el.remove(); }
  });
  expect(result.same).toBe(true); expect(result.rate).toBe(1);
  expect(result.state).toBe('running');
  expect(Math.abs(result.sought - 250)).toBeLessThanOrEqual(1);
  expect(result.time).toBeGreaterThanOrEqual(249);
  expect(result.time).toBeLessThanOrEqual(251 + result.elapsed);
});
