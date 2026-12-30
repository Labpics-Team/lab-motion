import { expect, test } from './fixtures/harness';

test('authored keyframes stay on one browser timeline through seek and interruption', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/dist/animate/index.js');
    const el = document.body.appendChild(document.createElement('div'));
    const read = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).e;
    const route = animate(el, { x: [0, 120, -40, 0], y: [20, 40, 20, 0] }, { duration: 800, times: [0, .25, .75, 1] });
    try {
      const effects = el.getAnimations();
      const a = effects[0]!;
      await a.ready;
      a.pause();
      const samples = [0, 200, 600, 800].map(ms => { a.currentTime = ms; return read(); });
      a.currentTime = 200;
      route.pause();
      const after = read();
      route.seek(600);
      const sought = read();
      route.play();
      const resumed = read();
      const next = animate(el, { x: 100 }, { duration: 200 });
      await route.finished;
      next.seek(200);
      await next.finished;
      return { samples, after, sought, resumed, count: effects.length, remaining: el.getAnimations().length, last: read() };
    } finally { route.cancel(); el.remove(); }
  });
  expect(result.count).toBe(1);
  expect(result.samples).toEqual([0, 120, -40, 0]);
  expect(result.after).toBe(120);
  expect(result.sought).toBe(-40);
  expect(result.resumed).toBeCloseTo(-40, 2);
  expect(result.remaining).toBe(0);
  expect(result.last).toBe(100);
});
