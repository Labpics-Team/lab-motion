import { expect, test } from './fixtures/harness';

test('Mixed playback paints the native phase from the first frame through seek, pause and resume', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const frame = () => new Promise(requestAnimationFrame);
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = 'width:40px;height:8px;will-change:transform';
    await frame();
    const run = playhead(animate(el, { x: [0, 4000], width: [40, 4040] }, { duration: 40000, ease: 'linear' }));
    await Promise.resolve();
    const pose = () => {
      const css = getComputedStyle(el);
      return { time: run.time, x: new DOMMatrixReadOnly(css.transform).m41, width: parseFloat(css.width) - 40 };
    };
    const moving = () => {
      const [effect] = el.getAnimations();
      if (!effect || typeof effect.currentTime !== 'number') throw Error('Missing native transform');
      return { ...pose(), native: effect.currentTime };
    };
    try {
      const start = moving();
      await frame(); const first = moving();
      const scrubs = [];
      for (const target of [2400, 600, 1700]) {
        run.seek(target); const at = moving();
        await frame(); scrubs.push({ target, at, next: moving() });
      }
      run.pause(); const paused = pose();
      await frame(); const held = pose();
      run.seek(1300); const scrub = pose();
      run.play(); const resumed = moving();
      await frame(); const playing = moving();
      run.timeScale = 0; const zero = moving();
      await frame(); const still = moving();
      run.timeScale = .5;
      await frame(); await frame(); const slow = moving();
      return { start, first, scrubs, paused, held, scrub, resumed, playing, zero, still, slow };
    } finally { run.stop(); el.remove(); }
  });
  const { start, first, scrubs, paused, held, scrub, resumed, playing, zero, still, slow } = result;
  for (const row of [start, first, ...scrubs.flatMap(s => [s.at, s.next]), resumed, playing, zero, still, slow]) {
    expect(row.time).toBe(row.native);
    // CSS widths are rounded to layout pixels; time itself must match exactly.
    expect(row.width).toBeCloseTo(row.native / 10, 1);
  }
  expect(start.time).toBe(0);
  expect(first.native).toBeGreaterThan(0);
  for (const { at, target, next } of scrubs) {
    expect(at.native).toBeCloseTo(target, 8);
    expect(next.native).toBeGreaterThan(at.native);
  }
  expect(paused.time).toBe(scrubs.at(-1)?.next.native);
  expect(paused.x).toBeCloseTo(paused.width, 1);
  expect(held).toEqual(paused);
  expect(scrub).toEqual({ time: 1300, x: 130, width: 130 });
  expect(resumed.time).toBeCloseTo(1300, 8);
  expect(playing.native).toBeGreaterThan(resumed.native);
  expect(still.time).toBe(zero.time);
  expect(slow.native).toBeGreaterThan(still.native);
});

test('Inherited phases stay independent until a shared seek, even with width first', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    el.style.width = '40px';
    const options = { duration: 40000, ease: 'linear' } as const;
    await new Promise(requestAnimationFrame);
    const x = animate(el, { x: 4000 }, options), width = animate(el, { width: 4040 }, options);
    x.seek(1400); width.seek(700);
    const run = playhead(animate(el, { width: 4040, x: 4000 }, options));
    try {
      const different = run.time;
      run.seek(2000);
      const at = run.time;
      await new Promise(requestAnimationFrame);
      const native = el.getAnimations()[0]?.currentTime;
      run.pause();
      return { different, at, native, paused: run.time, width: parseFloat(el.style.width) - 40 };
    } finally { run.stop(); x.stop(); width.stop(); el.remove(); }
  });
  expect(result.different).toBeUndefined();
  expect(result.at).toBeCloseTo(2000, 8);
  expect(result.native).toBeGreaterThan(2000);
  expect(result.paused).toBe(result.native);
  expect(result.width).toBeCloseTo(Number(result.native) / 10, 1);
});

test('A separate pause breaks a shared phase; a neighboring transform cannot hide the matching opacity', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = 'width:40px;opacity:0';
    const options = { duration: 40000, ease: 'linear' } as const;
    await new Promise(requestAnimationFrame);
    const x = animate(el, { x: 4000 }, options);
    x.seek(5000);
    const [other] = el.getAnimations();
    const initial = playhead(animate(el, { width: 4040, opacity: 1 }, options));
    initial.seek(2000);
    const opacity = el.getAnimations().find(effect => effect !== other);
    try {
      await new Promise(requestAnimationFrame);
      const time = initial.time, native = opacity?.currentTime;
      const width = animate(el, { width: 4040 }, options);
      width.pause();
      await new Promise(requestAnimationFrame);
      width.play();
      const joined = playhead(animate(el, { width: 4040, opacity: 1 }, options));
      try { return { time, native, joined: joined.time }; }
      finally { joined.stop(); width.stop(); }
    } finally { initial.stop(); x.stop(); el.remove(); }
  });
  expect(result.native).toBeGreaterThan(2000);
  expect(result.time).toBe(result.native);
  expect(result.joined).toBeUndefined();
});
