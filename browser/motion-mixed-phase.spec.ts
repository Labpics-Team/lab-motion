import { expect, test } from './fixtures/harness';

test('Mixed playback keeps its place from the first frame through scrub, hold and resume', async ({ page }) => {
  const observed = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div');
    el.style.cssText = 'width:40px;height:8px;will-change:transform';
    document.body.append(el);
    const run = playhead(animate(el, { x: [0, 400], width: [40, 440] }, { duration: 4000, ease: 'linear' }));
    const frame = () => new Promise(requestAnimationFrame);
    const pose = () => {
      const css = getComputedStyle(el);
      return { time: run.time, x: new DOMMatrixReadOnly(css.transform).m41, width: Number.parseFloat(css.width) - 40 };
    };
    try {
      const count = el.getAnimations().length;
      const start = run.time;
      await frame(); const first = run.time;
      await frame(); const playing = run.time;
      const scrubbed = [];
      for (const target of [2400, 600, 1700]) {
        run.seek(target);
        const at = run.time;
        await frame();
        scrubbed.push({ target, at, next: run.time });
      }
      run.pause(); const paused = pose();
      await frame(); const still = pose();
      run.seek(1300); const heldScrub = pose();
      run.play(); const resumed = run.time;
      await frame(); await frame(); const moving = run.time;
      run.timeScale = 0; const zero = pose();
      await frame(); await frame(); const zeroLater = pose();
      run.timeScale = 1;
      await frame(); await frame(); const movingAgain = run.time;
      return { count, start, first, playing, scrubbed, paused, still, heldScrub, resumed, moving, zero, zeroLater, movingAgain };
    } finally { run.stop(); el.remove(); }
  });
  expect(observed.count).toBe(1); // Transform is native; layout width is JS.
  expect(observed.start).toBeCloseTo(0, 3);
  expect(observed.first).toBeDefined();
  expect(observed.playing).toBeGreaterThan(observed.start!);
  for (const { target, at, next } of observed.scrubbed) {
    expect(at).toBeCloseTo(target, 3);
    expect(next).toBeGreaterThanOrEqual(target);
  }
  expect(observed.paused.time).toBeDefined();
  expect(observed.still).toEqual(observed.paused);
  expect(observed.heldScrub).toEqual({ time: 1300, x: 130, width: 130 });
  expect(observed.resumed).toBeCloseTo(1300, 3);
  expect(observed.moving).toBeGreaterThan(1300);
  expect(observed.zero.time).toBeDefined();
  expect(observed.zeroLater.time).toBeCloseTo(observed.zero.time!, 3);
  for (const sample of [observed.paused, observed.zeroLater]) {
    expect(Math.abs(sample.x - sample.time! / 10)).toBeLessThan(1);
    expect(Math.abs(sample.width - sample.time! / 10)).toBeLessThan(1);
  }
  expect(observed.movingAgain).toBeGreaterThan(observed.zero.time!);
});

test('A real mixed phase difference stays visible until the successor seeks', async ({ page }) => {
  const observed = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div');
    el.style.cssText = 'width:40px;height:8px;will-change:transform';
    document.body.append(el);
    const options = { duration: 4000, ease: 'linear' } as const;
    const x = animate(el, { x: 400 }, options);
    const width = animate(el, { width: 440 }, options);
    const frame = () => new Promise(requestAnimationFrame);
    await Promise.all(el.getAnimations().map(effect => effect.ready));
    x.seek(1400); width.seek(700);
    const successor = playhead(animate(el, { x: 400, width: 440 }, options));
    try {
      const different = successor.time;
      successor.seek(2000); await frame();
      successor.pause();
      const resynced = successor.time;
      const originals = [await x.finished, await width.finished].map(result => result.status);
      return { different, resynced, originals };
    } finally { successor.stop(); x.stop(); width.stop(); el.remove(); }
  });
  expect(observed.different).toBeUndefined();
  expect(observed.resynced).toBeGreaterThanOrEqual(2000);
  expect(observed.originals).toEqual(['stopped', 'stopped']);
});
