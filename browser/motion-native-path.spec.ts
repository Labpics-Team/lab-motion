import { expect, test } from './fixtures/harness';

for (const sequence of [false, true]) test(`a whole path can run without frame callbacks, sequence=${sequence}`, async ({ page }) => {
  const result = await page.evaluate(async sequence => {
    const motion = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    el.style.transform = 'skewX(15deg)';
    const raf = window.requestAnimationFrame;
    let requests = 0;
    window.requestAnimationFrame = cb => { requests++; return raf.call(window, cb); };
    const read = () => {
      const style = getComputedStyle(el), m = new DOMMatrixReadOnly(style.transform);
      return [m.e, m.f, m.c, +style.opacity];
    };
    const run = sequence ? motion.sequence([
      [el, { x: [0, 100], y: [20, 0], opacity: [0, .7] }, { ease: 'linear', duration: 250 }],
      [el, { x: -50, y: 60, opacity: 1 }, { ease: 'linear', duration: 750 }],
    ], { delay: 80 }) : motion.animate(el, { x: [0, 100, -50], y: [20, 0, 60], opacity: [0, .7, 1] },
      { duration: 1000, delay: 80, ease: 'linear', times: [0, .25, 1] });
    try {
      await Promise.resolve();
      const effects = el.getAnimations();
      const poses = [];
      for (const t of [0, 205, 330, 705, 108, 580]) {
        run.seek(t); poses.push({ t, pose: read() });
      }
      run.pause(); const held = read(); run.play(); run.seek(580);
      const resumed = read(), count = requests;
      const next = motion.animate(el, { x: 150 }, { duration: 300, ease: 'linear' });
      next.pause(); const takeover = read();
      run.finish(); const rest = read();
      next.finish();
      return { poses, held, resumed, takeover, rest, count, effects: effects.length, final: read(), remaining: el.getAnimations().length,
        statuses: (await Promise.all([run.finished, next.finished])).map(s => s.status) };
    } finally { window.requestAnimationFrame = raf; run.stop(); el.remove(); }
  }, sequence);
  expect(result.count).toBe(0);
  expect(result.effects).toBeGreaterThan(0);
  for (const { t, pose } of result.poses) {
    const first = Math.min(1, Math.max(0, t - 80) / 250), last = Math.max(0, t - 330) / 750;
    const expected = [100 * first - 150 * last, 20 - 20 * first + 60 * last, Math.tan(Math.PI / 12), .7 * first + .3 * last];
    pose.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 3));
  }
  const at580 = result.poses.at(-1)!.pose;
  for (const pose of [result.held, result.resumed]) pose.forEach((v, i) => expect(v).toBeCloseTo(at580[i]!, 2));
  // Takeover starts on the host clock: synchronous calls can pass a millisecond.
  result.takeover.forEach((v, i) => expect(Math.abs(v - at580[i]!)).toBeLessThan(1));
  expect(result.rest[0]).toBeCloseTo(result.takeover[0]!, 2); expect(result.rest[1]).toBeCloseTo(60, 2);
  expect(result.final[0]).toBe(150); expect(result.final[3]).toBe(1);
  expect(result.statuses).toEqual(['stopped', 'finished']);
  expect(result.remaining).toBe(0);
});
