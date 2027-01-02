import { expect, test } from './fixtures/harness';

test('native speed сохраняет тот же Animation и не создаёт собственных кадров', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div'), raw = document.createElement('div'); document.body.append(el, raw);
    const request = window.requestAnimationFrame; let frames = 0;
    window.requestAnimationFrame = callback => { frames++; return request.call(window, callback); };
    const run = playhead(animate(el, { x: [0, 100] }, { duration: 1000 }));
    await Promise.resolve();
    const effect = el.getAnimations()[0]!;
    const control = raw.animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(100px)' }], { duration: 1000, fill: 'both', easing: 'linear' });
    const x = (target: Element) => new DOMMatrixReadOnly(getComputedStyle(target).transform).m41;
    effect.pause(); control.pause(); await Promise.all([effect.ready, control.ready]);
    effect.currentTime = control.currentTime = 400;
    try {
      const samples = [];
      for (const rate of [2, .5, 1, 0, 3]) {
        run.timeScale = rate; control.updatePlaybackRate(rate); await Promise.all([effect.ready, control.ready]);
        samples.push({ time: run.time, requested: run.timeScale, native: effect.playbackRate,
          pose: x(el), reference: x(raw), same: el.getAnimations()[0] === effect });
      }
      run.finish(); await run.finished;
      return { samples, frames, remaining: el.getAnimations().length, final: x(el) };
    } finally { run.stop(); control.cancel(); window.requestAnimationFrame = request; el.remove(); raw.remove(); }
  });
  for (const row of result.samples) {
    expect(row.time).toBe(400); expect(row.requested).toBe(row.native);
    expect(row.pose).toBeCloseTo(row.reference, 3); expect(row.pose).toBeCloseTo(40, 3); expect(row.same).toBe(true);
  }
  expect(result.frames).toBe(0); expect(result.remaining).toBe(0); expect(result.final).toBe(100);
});

test('mixed native/main сохраняет позицию при speed, pause и reverse', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div'); el.style.width = '100px'; document.body.append(el);
    const run = playhead(animate(el, { x: [0, 100], width: [100, 200] }, { duration: 1000 }));
    run.seek(400); run.timeScale = 2;
    const effect = el.getAnimations()[0]!; effect.pause(); await effect.ready; effect.currentTime = 528;
    Object.assign(window, { transportTest: { el, run } });
  });
  await page.clock.runFor(64);
  const result = await page.evaluate(async () => {
    const { el, run } = (window as unknown as { transportTest: { el: HTMLElement; run: import('../src/motion/types.js').MotionPlayback } }).transportTest;
    try {
      run.pause();
      const style = getComputedStyle(el);
      const result = { x: new DOMMatrixReadOnly(style.transform).m41, width: Number.parseFloat(style.width), time: run.time };
      run.reverse(); run.seek(250); const paused = run.state, rate = run.timeScale;
      run.finish(); await run.finished;
      return { ...result, paused, rate, remaining: el.getAnimations().length };
    } finally { run.stop(); el.remove(); Reflect.deleteProperty(window, 'transportTest'); }
  });
  expect(result.time).toBe(528); expect(result.x).toBeCloseTo(52.8, 2);
  expect(result.width).toBeCloseTo(152.8, 1); expect(result.paused).toBe('paused'); expect(result.rate).toBe(-2);
  expect(result.remaining).toBe(0);
});

test('новый reverse не принимает поздний finished предыдущего направления', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div'); document.body.append(el);
    const run = playhead(animate(el, { x: [0, 100] }, { duration: 1000 })); await Promise.resolve(); const effect = el.getAnimations()[0]!;
    try {
      effect.finish(); run.reverse(); await Promise.resolve(); const live = run.state;
      run.pause(); run.seek(500);
      const position = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
      run.stop(); const outcome = await run.finished;
      return { live, position, outcome, remaining: el.getAnimations().length };
    } finally { run.stop(); el.remove(); }
  });
  expect(result.live).toBe('running'); expect(result.position).toBeCloseTo(50, 2);
  expect(result.outcome).toEqual({ status: 'stopped' }); expect(result.remaining).toBe(0);
});

test('Reverse continues from the native pose and reaches the start in JS', async ({ page }) => {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(60_000);
  const runs = await page.evaluateHandle(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const starts = [100, 100.00000000000001, .001, 999.999].map(start => {
      const el = document.body.appendChild(document.createElement('div'));
      const run = playhead(animate(el, { x: [0, 100] }, { duration: 1000, ease: 'linear' }));
      return { start, el, run };
    });
    await Promise.resolve();
    return starts.map(({ start, el, run }) => {
      if (el.getAnimations().length !== 1) throw Error('Expected native playback');
      run.seek(start);
      run.reverse();
      const x = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
      let status: string | undefined;
      void run.finished.then(result => { status = result.status; });
      return { start, x, from: x(), effects: el.getAnimations().length, end: () => [status, run.time, x()] };
    });
  });
  await page.clock.runFor(16);
  const first = await runs.evaluate(rows => rows.map(({ start, from, x, effects }) => ({ start, from, x: x(), effects })));
  for (const { start, from, x, effects } of first) {
    expect(effects).toBe(0);
    expect(from, `handoff at ${start} ms`).toBeCloseTo(start / 10, 1);
    expect(x, `reverse from ${start} ms`).toBeCloseTo(Math.max(0, start - 16) / 10, 1);
  }
  await page.clock.fastForward(1000);
  const end = await runs.evaluate(rows => rows.map(row => row.end()));
  for (const result of end) expect(result).toEqual(['finished', 0, 0]);
});

test('reduced-motion завершён до поздних transport-команд', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const result = await page.evaluate(async () => {
    const { scope, playhead } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('div'); document.body.append(root); const area = scope(root);
    try {
      const run = playhead(area.animate(root, { x: [0, 100] }, { duration: 1000 })); await run.finished;
      run.timeScale = -1; run.reverse(); run.seek(10); run.play();
      return { state: run.state, time: run.time, duration: run.duration,
        x: new DOMMatrixReadOnly(getComputedStyle(root).transform).m41, effects: root.getAnimations().length };
    } finally { area.dispose(); root.remove(); }
  });
  expect(result).toEqual({ state: 'finished', time: 0, duration: 0, x: 100, effects: 0 });
});

test('общая JS-перемотка не раздвигает элементы на следующем кадре', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const strip = document.createElement('div');
    strip.innerHTML = '<div style="width:16px;height:4px;background:red"></div>'.repeat(100);
    document.body.append(strip);
    const targets = [...strip.children];
    // Авторская кривая оставляет оба свойства на главном потоке.
    const run = playhead(animate(targets, { x: [0, 1000], opacity: [0, 1] }, { duration: 10_000, ease: t => t }));
    const pose = () => {
      const { transform, opacity } = getComputedStyle(targets[0]!);
      const aligned = targets.every(el => {
        const css = getComputedStyle(el);
        return css.transform === transform && css.opacity === opacity;
      });
      return { x: new DOMMatrixReadOnly(transform).m41, alpha: Number(opacity), aligned };
    };
    try {
      run.seek(8000); run.seek(2500);
      const time = run.time, immediate = pose();
      await new Promise(requestAnimationFrame);
      const next = pose();
      run.pause();
      return { time, immediate, next, paused: pose(), held: run.time };
    } finally { run.stop(); strip.remove(); }
  });
  expect(result.immediate).toEqual({ x: 250, alpha: .25, aligned: true });
  expect(result.time).toBeDefined();
  for (const pose of [result.next, result.paused]) {
    expect(pose.aligned).toBe(true);
    expect(pose.x).toBeCloseTo(pose.alpha * 1000, 1);
  }
  expect(result.held).toBeDefined();
});

test('The visible pose survives zero speed and resumes on the same native effect', async ({ page }) => {
  const cases = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const frame = () => new Promise(requestAnimationFrame);
    const results = [];
    for (const mixed of [false, true]) {
      const element = document.createElement('div');
      element.style.cssText = 'width:80px;height:24px;will-change:transform';
      document.body.append(element);
      const properties: import('../src/motion/types.js').MotionProperties = mixed ? { x: [0, 400], width: [80, 400] } : { x: [0, 400] };
      const run = playhead(animate(element, properties, { duration: 4000, ease: 'linear' }));
      const pose = () => {
        const css = getComputedStyle(element);
        return { x: new DOMMatrixReadOnly(css.transform).m41, width: parseFloat(css.width) };
      };
      try {
        run.pause(); run.seek(1300); run.play();
        const effect = element.getAnimations()[0];
        if (!effect) throw new Error('Expected browser-owned transform');
        await effect.ready; await frame();
        const before = pose();
        run.timeScale = 0;
        const immediate = pose();
        await frame(); const first = pose();
        await frame(); const held = pose();
        const sameWhileHeld = element.getAnimations()[0] === effect;
        run.timeScale = 0.5;
        await effect.ready; await frame(); await frame();
        results.push({ mixed, before, immediate, first, held, resumed: pose(), sameWhileHeld,
          sameAfterResume: element.getAnimations()[0] === effect });
      } finally { run.stop(); element.remove(); }
    }
    return results;
  });
  for (const { mixed, before, immediate, first, held, resumed, sameWhileHeld, sameAfterResume } of cases) {
    expect(before.x).toBeGreaterThan(100); // A plausible-looking reset to the first pose is not a hold.
    expect(Math.abs(immediate.x - before.x)).toBeLessThan(1.25);
    for (const sample of [first, held]) expect(Math.abs(sample.x - immediate.x)).toBeLessThan(1.25);
    expect(Math.abs(held.x - first.x)).toBeLessThan(0.125);
    expect(resumed.x).toBeGreaterThan(held.x);
    if (mixed) {
      expect(Math.abs(held.width - immediate.width)).toBeLessThan(0.125);
      expect(resumed.width).toBeGreaterThan(held.width);
    }
    expect(sameWhileHeld && sameAfterResume).toBe(true);
  }
});

test('two spring retargets in the same turn inherit the native speed once', async ({ page }) => {
  const values = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const sample = async (rate: number, twice: boolean) => {
      const el = document.body.appendChild(document.createElement('div'));
      const duration = 500 * rate;
      const run = playhead(animate(el, { x: [0, 100] }, { duration, ease: 'linear' }));
      await Promise.resolve();
      const effect = el.getAnimations()[0]!;
      run.timeScale = rate;
      await effect.ready;
      effect.currentTime = duration / 2;
      const spring = { response: 420, bounce: .2 };
      if (twice) animate(el, { x: 200 }, { spring });
      const next = animate(el, { x: 300 }, { spring });
      next.seek(45);
      const x = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
      next.stop();
      el.remove();
      return x;
    };
    return [await sample(1, false), await sample(2, false), await sample(2, true)] as const;
  });
  expect(values[0]).toBeGreaterThan(50);
  expect(values[1]).toBeCloseTo(values[0], 1);
  expect(values[2]).toBeCloseTo(values[0], 1);
});
