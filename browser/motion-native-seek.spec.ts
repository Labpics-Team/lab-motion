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

test('seek while play and rate changes are pending preserves the owned effect and rate', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div');
    document.body.append(el);
    const run = animate(el, { x: [0, 100] }, { duration: 1000, ease: 'linear' });
    const effect = el.getAnimations()[0]!;
    try {
      effect.updatePlaybackRate(2);
      run.seek(250);
      await effect.ready;
      return { same: el.getAnimations()[0] === effect, rate: effect.playbackRate, time: Number(effect.currentTime) };
    } finally { run.stop(); el.remove(); }
  });
  expect(result.same).toBe(true); expect(result.rate).toBe(1);
  expect(result.time).toBeGreaterThanOrEqual(249); expect(result.time).toBeLessThan(350);
});

test('rapid native seeks show the requested pose on the first frame across 100 elements', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('div');
    root.innerHTML = '<div></div>'.repeat(100);
    document.body.append(root);
    const targets = [...root.children];
    const run = playhead(animate(targets, { x: [20, 120], opacity: [.1, .9] }, { duration: 1000, delay: 100, ease: 'linear' }));
    const perTarget = targets.map(el => el.getAnimations());
    const effects = perTarget.flat();
    const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    const pose = (el: Element) => {
      const css = getComputedStyle(el);
      return [new DOMMatrixReadOnly(css.transform).m41, Number(css.opacity) * 100];
    };
    const expectedPose = (time: number) => {
      const p = Math.min(1, Math.max(0, (time - 100) / 1000));
      return [20 + p * 100, 10 + p * 80];
    };
    const error = (time: number) => {
      const expected = expectedPose(time);
      return Math.max(...targets.flatMap(el => {
        const [x, opacity] = pose(el);
        return [Math.abs(x! - expected[0]!), Math.abs(opacity! - expected[1]!)];
      }));
    };
    const outside = (value: number, a: number, b: number) => Math.max(0, Math.min(a, b) - value, value - Math.max(a, b));
    try {
      await Promise.all(effects.map(effect => effect.ready));
      const rows = [];
      for (const time of [50, 900, 200, 950, 125, 750]) {
        const issued = performance.now(), timeline = Number(document.timeline.currentTime);
        run.seek(time);
        const latest = () => time + Math.max(0, performance.now() - issued, Number(document.timeline.currentTime) - timeline);
        // First establish that every native effect received this command synchronously.
        const commandError = Math.max(...effects.map(effect => outside(Number(effect.currentTime), time, latest())));
        await frame();
        const current = targets.flatMap(el => el.getAnimations());
        // CSS and WAAPI share a clock, but the browser can sample that clock
        // at different instants during a long computed-style readback.
        // Compare each property with its own native phase, not the timestamp
        // of a different element, and separately bound the phase itself.
        let phaseError = 0, poseError = 0;
        for (const [i, el] of targets.entries()) {
          const native = perTarget[i]!;
          const before = native.map(effect => Number(effect.currentTime));
          const values = pose(el);
          const after = native.map(effect => Number(effect.currentTime));
          for (let j = 0; j < values.length; j++) {
            phaseError = Math.max(phaseError, outside(before[j]!, time, latest()), outside(after[j]!, time, latest()));
            poseError = Math.max(poseError, outside(values[j]!, expectedPose(before[j]!)[j]!, expectedPose(after[j]!)[j]!));
          }
        }
        rows.push({ error: poseError, phaseError, commandError, same: current.length === effects.length && current.every(effect => effects.includes(effect)) });
      }
      run.pause();
      const beforePause = targets.map(pose);
      await frame();
      const pausedError = Math.max(...targets.flatMap((el, i) => pose(el).map((value, j) => Math.abs(value - beforePause[i]![j]!))));
      run.seek(325);
      await frame();
      const scrubError = error(325), paused = run.state;
      run.seek(1100);
      const outcome = await run.finished;
      return { initial: effects.length, rows, pausedError, scrubError, paused, outcome, final: error(1100), remaining: targets.flatMap(el => el.getAnimations()).length };
    } finally { run.stop(); root.remove(); }
  });
  expect(result.initial).toBe(200);
  for (const row of result.rows) {
    expect(row.error).toBeLessThan(.5);
    expect(row.commandError).toBeLessThan(5);
    expect(row.phaseError).toBeLessThan(5);
    expect(row.same).toBe(true);
  }
  expect(result.pausedError).toBeLessThan(.5);
  expect(result.scrubError).toBeLessThan(.1);
  expect(result.paused).toBe('paused');
  expect(result.outcome).toEqual({ status: 'finished' });
  expect(result.final).toBeLessThan(.1);
  expect(result.remaining).toBe(0);
});

test('external native cancellation preserves the latest sought pose without overwriting an outside style', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const rows = [];
    for (const outside of ['none', 'before', 'after']) {
      const el = document.createElement('div');
      document.body.append(el);
      const run = animate(el, { x: [20, 120] }, { duration: 1000, ease: 'linear' });
      try {
        const effect = el.getAnimations()[0]!;
        await effect.ready;
        if (outside === 'before') el.style.transform = 'translateX(42px)';
        run.seek(800); run.seek(300);
        if (outside === 'after') el.style.transform = 'translateX(42px)';
        effect.cancel();
        const outcome = await run.finished;
        const x = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
        const next = animate(el, { x: 100 }, { duration: 1000, ease: 'linear' });
        const from = (el.getAnimations()[0]!.effect as KeyframeEffect).getKeyframes()[0]!.transform;
        next.stop();
        rows.push({ x, from: new DOMMatrixReadOnly(String(from)).m41, outcome });
      } finally { run.stop(); el.remove(); }
    }
    return rows;
  });
  expect(result).toEqual([
    { x: 50, from: 50, outcome: { status: 'stopped' } },
    { x: 42, from: 42, outcome: { status: 'stopped' } },
    { x: 42, from: 42, outcome: { status: 'stopped' } },
  ]);
});
