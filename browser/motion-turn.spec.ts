import { expect, test } from './fixtures/harness';

for (const dx of [0, 1e-7, -80]) test(`a straight release keeps moving at the turning point (dx=${dx})`, async ({ page }) => {
  const result = await page.evaluate(async dx => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    const read = () => new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const lead = animate(el, { x: [0, 240], y: [0, -120] }, { duration: 480, ease: 'linear' });
    await Promise.resolve();
    const donor = el.getAnimations()[0]!;
    await donor.ready; donor.pause(); donor.currentTime = 160;
    const run = animate(el, { x: 80 + dx, y: -40 - dx / 2 }, { spring: { mass: 1, stiffness: 144, damping: 24 } });
    try {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      const effect = el.getAnimations()[0]!;
      await effect.ready; effect.pause();
      const samples = [0, 1, 10, 50, 80, 100, 200, 600, run.duration].map(t => {
        effect.currentTime = t;
        const { e, f } = read();
        return { t: t / 1000, e, f };
      });
      effect.currentTime = 89;
      const before = read().e;
      run.pause(); const drift = read().e - before;
      run.finish();
      return { count: (effect.effect as KeyframeEffect).getKeyframes().length, samples, drift,
        remaining: el.getAnimations().length, results: await Promise.all([lead.finished, run.finished]) };
    } finally { run.stop(); el.remove(); }
  }, dx);
  expect(result.count).toBe(2);
  for (const { t, e, f } of result.samples) {
    const decay = Math.exp(-12 * t);
    expect(e).toBeCloseTo(80 + dx * (1 - (1 + 12 * t) * decay) + 500 * t * decay, 1);
    expect(f).toBeCloseTo(-e / 2, 2);
  }
  expect(result.drift).toBeCloseTo(0, 2);
  expect(result.remaining).toBe(0);
  expect(result.results.map(x => x.status)).toEqual(['stopped', 'finished']);
});

for (const rotated of [false, true]) test(`turn preserves the displayed matrix at every handoff, rotated=${rotated}`, async ({ page }) => {
  const result = await page.evaluate(async rotated => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    if (rotated) el.style.transform = 'rotate(25deg) scale(1.3,.8)';
    const matrix = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).toFloat64Array();
    const original = matrix();
    const lead = animate(el, { x: [0, 150], y: [0, 60] }, { duration: 300, ease: 'linear' });
    await Promise.resolve();
    const donor = el.getAnimations()[0]!;
    await donor.ready; donor.pause(); donor.currentTime = 100;
    const run = animate(el, { x: 0, y: 100 }, { spring: { response: 320 } });
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    const [effect] = el.getAnimations();
    await effect!.ready; effect!.pause();
    let distortion = 0, drift = 0, error = 0;
    for (const ms of [0, .2, 17, 91.5, 260, 432, 100]) {
      effect!.currentTime = ms;
      const m = matrix(), w = 2 * Math.PI / 320, e = Math.exp(-w * ms);
      const x = (50 * (1 + w * ms) + ms / 2) * e, y = 100 + (-80 * (1 + w * ms) + ms / 5) * e;
      error = Math.max(error, Math.abs(m[12]! - x), Math.abs(m[13]! - y));
      for (const i of [0, 1, 4, 5]) distortion = Math.max(distortion, Math.abs(m[i]! - original[i]!));
    }
    const before = matrix(), next = animate(el, { x: 30, y: 40 });
    await Promise.resolve();
    const after = matrix();
    before.forEach((v, i) => { drift = Math.max(drift, Math.abs(v - after[i]!)); });
    next.finish();
    return { distortion, error, drift, effects: el.getAnimations().length,
      statuses: (await Promise.all([lead.finished, run.finished, next.finished])).map(r => r.status) };
  }, rotated);
  expect(result.error).toBeLessThan(.05);
  expect(result.drift).toBeLessThan(.005);
  expect(result.distortion).toBeLessThan(.00001);
  expect(result.effects).toBe(0);
  expect(result.statuses).toEqual(['stopped', 'stopped', 'finished']);
});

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
