import { expect, test } from './fixtures/harness';

for (const dx of [0, 1e-7, -25]) test(`turn keeps sideways speed on the browser timeline (dx=${dx})`, async ({ page }) => {
  const result = await page.evaluate(async dx => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    const pose = () => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return [matrix.e, matrix.f];
    };
    const lead = animate(el, { x: [0, 240] }, { duration: 480, ease: 'linear' });
    await Promise.resolve();
    const donor = el.getAnimations()[0]!;
    await donor.ready;
    donor.pause(); donor.currentTime = 160;
    const x = pose()[0]!;
    const turn = animate(el, { x: x + dx, y: 120 }, { spring: { mass: 1, stiffness: 25, damping: 10 } });
    try {
      for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
      const effects = el.getAnimations();
      if (effects.length !== 1 || effects[0] === donor) throw Error('The browser never received the turn');
      const flight = effects[0]!;
      await flight.ready;
      flight.pause();
      const samples = [0, 10, 125, 200, 310, 450].map(t => {
        flight.currentTime = t;
        return { t: t / 1000, x: pose()[0], y: pose()[1] };
      });
      const before = pose();
      const next = animate(el, { x: 20, y: 50 });
      await Promise.resolve();
      const after = pose();
      turn.finish(); next.finish();
      return { x, samples, before, after, final: pose(), effects: el.getAnimations().length,
        results: await Promise.all([lead.finished, turn.finished, next.finished]) };
    } finally { turn.stop(); el.remove(); }
  }, dx);
  for (const { t, x, y } of result.samples) {
    const decay = Math.exp(-5 * t), progress = 1 - (1 + 5 * t) * decay;
    expect(x).toBeCloseTo(result.x + dx * progress + 500 * t * decay, 1);
    expect(y).toBeCloseTo(120 * progress, 1);
  }
  result.after.forEach((c, i) => expect(c).toBeCloseTo(result.before[i]!, 2));
  expect(result.final).toEqual([20, 50]);
  expect(result.effects).toBe(0);
  expect(result.results.map(r => r.status)).toEqual(['stopped', 'stopped', 'finished']);
});
