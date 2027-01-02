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
    await Promise.resolve();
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
    await Promise.resolve();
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
    await Promise.resolve();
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

test('rapid native seeks show the requested pose on the first frame across 100 elements', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate, playhead } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('div');
    root.innerHTML = '<div></div>'.repeat(100);
    document.body.append(root);
    const targets = [...root.children];
    const duration = 4000, delay = 100, distance = 400;
    const run = playhead(animate(targets, { x: [20, 20 + distance], opacity: [.1, .9] }, { duration, delay, ease: 'linear' }));
    // Bracket the batch with two browser-native controls. The first is farther
    // along than the last even if applying a seek to 100 elements takes time.
    const reference = () => {
      const el = root.appendChild(document.createElement('div'));
      const opts = { duration, delay, fill: 'both' } as const;
      const effects = [
        el.animate([{ transform: 'translateX(20px)' }, { transform: 'translateX(' + (20 + distance) + 'px)' }], opts),
        el.animate([{ opacity: .1 }, { opacity: .9 }], opts),
      ];
      return { el, effects, seek(t: number) { for (const effect of effects) effect.currentTime = t; } };
    };
    const leading = reference(), trailing = reference();
    const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    // All starts in this turn are published together, before paint.
    await Promise.resolve();
    const perTarget = targets.map(el => el.getAnimations());
    const effects = perTarget.flat();
    const pose = (el: Element) => {
      const css = getComputedStyle(el);
      return [new DOMMatrixReadOnly(css.transform).m41, Number(css.opacity) * distance];
    };
    const expectedPose = (time: number) => {
      const p = Math.min(1, Math.max(0, (time - delay) / duration));
      return [20 + p * distance, (.1 + p * .8) * distance];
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
      await Promise.all([...effects, ...leading.effects, ...trailing.effects].map(effect => effect.ready));
      const rows = [];
      for (const time of [50, 900, 200, 950, 125, 750]) {
        const issued = performance.now(), timeline = Number(document.timeline.currentTime);
        leading.seek(time); run.seek(time); trailing.seek(time);
        const latest = () => time + Math.max(0, performance.now() - issued, Number(document.timeline.currentTime) - timeline);
        // First establish that every native effect received this command synchronously.
        const commandError = Math.max(...effects.map(effect => outside(Number(effect.currentTime), time, latest())));
        await frame();
        const current = targets.flatMap(el => el.getAnimations());
        // WebKit can paint a later pose while Animation.currentTime stays
        // fixed for this callback. Compare CSS with CSS, then separately
        // verify every underlying effect received the requested time.
        let phaseError = 0, poseError = 0, referenceSpan = 0;
        for (const [i, el] of targets.entries()) {
          const native = perTarget[i]!;
          const before = native.map(effect => Number(effect.currentTime));
          const low = pose(trailing.el), values = pose(el), high = pose(leading.el);
          const after = native.map(effect => Number(effect.currentTime));
          for (let j = 0; j < values.length; j++) {
            phaseError = Math.max(phaseError, outside(before[j]!, time, latest()), outside(after[j]!, time, latest()));
            referenceSpan = Math.max(referenceSpan, Math.abs(high[j]! - low[j]!));
            poseError = Math.max(poseError, outside(values[j]!, low[j]!, high[j]!));
          }
        }
        rows.push({ error: poseError, referenceSpan, phaseError, commandError, same: current.length === effects.length && current.every(effect => effects.includes(effect)) });
      }
      run.pause();
      const beforePause = targets.map(pose);
      await frame();
      const pausedError = Math.max(...targets.flatMap((el, i) => pose(el).map((value, j) => Math.abs(value - beforePause[i]![j]!))));
      run.seek(325);
      await frame();
      const scrubError = error(325), paused = run.state;
      run.seek(duration + delay);
      const outcome = await run.finished;
      return { initial: effects.length, rows, pausedError, scrubError, paused, outcome, final: error(duration + delay), remaining: targets.flatMap(el => el.getAnimations()).length };
    } finally { run.stop(); for (const effect of [...leading.effects, ...trailing.effects]) effect.cancel(); root.remove(); }
  });
  expect(result.initial).toBe(200);
  for (const row of result.rows) {
    expect(row.referenceSpan).toBeLessThan(1);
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
        await Promise.resolve();
        const effect = el.getAnimations()[0]!;
        await effect.ready;
        if (outside === 'before') el.style.transform = 'translateX(42px)';
        run.seek(800); run.seek(300);
        if (outside === 'after') el.style.transform = 'translateX(42px)';
        effect.cancel();
        const outcome = await run.finished;
        const x = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
        const next = animate(el, { x: 100 }, { duration: 1000, ease: 'linear' });
        await Promise.resolve();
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


test('Paused spring scrub reverses at the next visible frame', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const state = await page.evaluateHandle(async () => {
    const { animate } = await import('/dist/animate/index.js');
    const range = document.createElement('input');
    range.type = 'range'; range.min = '0'; range.max = '360'; range.step = '60'; range.value = '0';
    const card = document.createElement('div');
    card.style.cssText = 'background:#28a880;width:16px;height:16px';
    document.body.append(range, card);
    const playback = animate(card, { x: [0, 100] }, { spring: { mass: 1, stiffness: 170, damping: 26 } });
    await Promise.resolve();
    const native = card.getAnimations().length;
    playback.pause();
    let inputIsTrusted = false;
    range.addEventListener('input', event => { inputIsTrusted = event.isTrusted; playback.seek(range.valueAsNumber); });
    return {
      async pose() {
        await new Promise(resolve => requestAnimationFrame(resolve));
        return { x: new DOMMatrixReadOnly(getComputedStyle(card).transform).m41, native, inputIsTrusted };
      },
      stop() { playback.cancel(); range.remove(); card.remove(); },
    };
  });
  const range = page.getByRole('slider');
  try {
    await range.press('ArrowRight');
    const first = await state.evaluate(value => value.pose());
    expect(first.native).toBe(1);
    expect(first.inputIsTrusted).toBe(true);
    expect(first.x).toBeGreaterThan(5);
    await range.press('End');
    await range.press('Home');
    expect((await state.evaluate(value => value.pose())).x).toBeCloseTo(0, 5);
    await range.press('ArrowRight');
    expect((await state.evaluate(value => value.pose())).x).toBeCloseTo(first.x, 5);
  } finally {
    await state.evaluate(value => value.stop());
    await state.dispose();
  }
});
