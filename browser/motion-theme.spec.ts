import { expect, test } from './fixtures/harness';

test('a color variable follows theme refinement during playback and after completion', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const parent = document.body, el = parent.appendChild(document.createElement('button'));
    const theme = (color: string) => parent.style.setProperty('--fill', color);
    // Computed relative colors can serialize to color(srgb …). Read the actual RGBA instead.
    const ctx = document.createElement('canvas').getContext('2d')!;
    const rgba = () => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const clock = { duration: 1000, ease: 'linear' } as const;
    theme('rgb(0 103 244 / 1)');
    const first = animate(el, { backgroundColor: ['rgb(0 114 238)', 'var(--fill)'] }, clock);
    first.pause(); first.seek(500);
    const mid = rgba();
    theme('rgb(255 208 0 / .6)');
    const refined = rgba();
    const second = animate(el, { backgroundColor: 'var(--alternate, #fff)' }, clock);
    await Promise.resolve();
    const caught = rgba();
    second.pause(); second.seek(500);
    const next = rgba();
    parent.style.setProperty('--alternate', '#0f0');
    second.finish();
    const end = rgba();
    parent.style.setProperty('--alternate', '#00f');
    const later = rgba();
    const statuses = (await Promise.all([first.finished, second.finished])).map(r => r.status);
    return { mid, refined, caught, next, end, later, statuses };
  });
  const mix = (a: number[], b: number[]) => a.map((v, i) => i === 3 ? (v + b[i]!) / 2 : Math.hypot(v, b[i]!) / Math.SQRT2);
  const start = [0, 114, 238, 255], refined = mix(start, [255, 208, 0, 153]);
  for (const [key, expected] of Object.entries({ mid: mix(start, [0, 103, 244, 255]), refined, caught: refined,
    next: mix(refined, [255, 255, 255, 255]), end: [0, 255, 0, 255], later: [0, 0, 255, 255] })) {
    const got = result[key as keyof Omit<typeof result, 'statuses'>];
    expected.forEach((value, i) => expect(Math.abs(got[i]! - value), `${key}: ${got}`).toBeLessThan(2));
  }
  expect(result.statuses).toEqual(['stopped', 'finished']);
});

test('stop freezes the displayed color but finishing binds the selected variable even if colors match', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    const color = () => getComputedStyle(el).color;
    el.style.cssText = 'color: black; --a: #fff; --b: #fff';
    const clock = { duration: 1000, ease: 'linear' } as const;
    const first = animate(el, { color: 'var(--a)' }, clock);
    first.pause(); first.seek(500);
    el.style.setProperty('--a', '#f00');
    first.stop(); el.style.setProperty('--a', '#fff');
    const frozen = color();
    const second = animate(el, { color: 'var(--a)' }, clock);
    const last = animate(el, { color: 'var(--b)' }, clock);
    last.finish(); el.style.setProperty('--b', '#0f0');
    const bound = color();
    animate(el, { color: 'var(--a)' }, { reducedMotion: 'always' });
    el.style.setProperty('--a', '#00f');
    return { frozen, bound, reduced: color(), statuses: (await Promise.all([first.finished, second.finished, last.finished])).map(r => r.status) };
  });
  expect(result).toEqual({ frozen: 'rgb(180, 0, 0)', bound: 'rgb(0, 255, 0)', reduced: 'rgb(0, 0, 255)', statuses: ['stopped', 'stopped', 'finished'] });
});
