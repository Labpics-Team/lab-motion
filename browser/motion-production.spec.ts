import type { MotionScope, Playback } from '../src/motion/index.js';
import { expect, test } from './fixtures/harness';

for (const spring of [false, true]) test(`единый animate: геометрия и исходная шкала (spring=${spring})`, async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const result = await page.evaluate(async spring => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div'); el.style.cssText = 'width:40px;height:20px;transform-origin:0 0;opacity:0'; document.body.append(el);
    const options = spring ? { spring: { mass: 1, stiffness: 170, damping: 26 } } : { duration: 1000, ease: 'linear' as const };
    const c = animate(el, { x: [0, 200], rotate: [0, 720], opacity: [0, 1] }, options);
    await Promise.resolve();
    const initial = el.getAnimations().map(a => (a.effect as KeyframeEffect).getKeyframes().length);
    const samples: Array<{ fraction: number; x: number; held: number; resumed: number; cosine: number; sine: number }> = [];
    const x = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
    try {
      for (const fraction of [.12, .7, .3, .85]) {
        c.seek(c.duration * fraction);
        for (const effect of el.getAnimations()) effect.pause();
        const before = new DOMMatrixReadOnly(getComputedStyle(el).transform);
        c.pause(); const held = x(); c.play();
        for (const effect of el.getAnimations()) effect.pause();
        samples.push({ fraction, x: before.e, cosine: before.a, sine: before.b, held, resumed: x() });
      }
      c.finish(); const outcome = await c.finished;
      const final = { x: x(), opacity: Number(getComputedStyle(el).opacity), effects: el.getAnimations().length };
      return { initial, samples, outcome, final };
    } finally { c.stop(); el.remove(); }
  }, spring);
  // Сдвиг и два оборота делят одну кривую; opacity имеет собственную.
  expect(result.initial).toEqual([2, 2]);
  expect(result.samples[0]!.x).toBeGreaterThan(0);
  for (const row of result.samples) {
    const angle = row.x / 200 * 4 * Math.PI;
    expect(row.cosine).toBeCloseTo(Math.cos(angle), 3);
    expect(row.sine).toBeCloseTo(Math.sin(angle), 3);
    expect(Math.abs(row.x - row.held)).toBeLessThanOrEqual(.25);
    expect(Math.abs(row.x - row.resumed)).toBeLessThanOrEqual(.25);
    if (!spring) expect(row.x).toBeCloseTo(row.fraction * 200, 2);
  }
  expect(result.outcome).toEqual({ status: 'finished' });
  expect(result.final).toEqual({ x: 200, opacity: 1, effects: 0 });
});

test('смена цели на каждом кадре не замораживает движение', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = 'width:40px;height:20px;background:blue';
    const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    const update = (i: number) => animate(el, { x: 200, y: 10 * i, opacity: 1 - i / 10 }, { duration: 1000, ease: 'linear' });
    const pose = () => {
      const style = getComputedStyle(el);
      const { m41: x, m42: y } = new DOMMatrixReadOnly(style.transform);
      return { x, y, opacity: Number(style.opacity) };
    };
    await frame();
    const first = update(1);
    let last = first;
    try {
      for (let i = 2; i <= 6; i++) {
        await frame();
        last = update(i);
      }
      const during = pose();
      const outcome = await last.finished;
      return { during, final: pose(), first: await first.finished, last: outcome };
    } finally { last.stop(); el.remove(); }
  });
  expect(result.during.x).toBeGreaterThan(0);
  expect(result.during.y).toBeGreaterThan(0);
  expect(result.during.y).toBeLessThan(60);
  expect(result.during.opacity).toBeLessThan(1);
  expect(result.final).toEqual({ x: 200, y: 60, opacity: .4 });
  expect(result.first).toEqual({ status: 'stopped' });
  expect(result.last).toEqual({ status: 'finished' });
});

test('перехват одной оси сохраняет другую; старый controller безопасно освобождается', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div'); el.style.cssText = 'width:30px;height:30px'; document.body.append(el);
    const first = animate(el, { x: [0, 100], opacity: [0, 1] }, { duration: 1000, ease: 'linear' });
    await Promise.resolve();
    for (const effect of el.getAnimations()) { effect.pause(); effect.currentTime = 300; }
    const opacity = el.getAnimations().find(effect => (effect.effect as KeyframeEffect).getKeyframes()[0]!.opacity !== undefined)!;
    const second = animate(el, { x: 200 }, { duration: 1000, ease: 'linear' });
    await Promise.resolve();
    for (const effect of el.getAnimations()) effect.pause();
    const atStart = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
    first.stop();
    const alive = el.getAnimations().length;
    const same = animate(el, { x: 200 }, { duration: 1000, ease: 'linear' });
    second.stop(); same.finish(); await same.finished;
    const result = { atStart, alive, cancelledOpacity: opacity.playState === 'idle', first: await first.finished,
      second: await second.finished, remaining: el.getAnimations().length };
    el.remove(); return result;
  });
  expect(result.atStart).toBeCloseTo(30, 2); expect(result.alive).toBe(1);
  expect(result.first).toEqual({ status: 'stopped' }); expect(result.second).toEqual({ status: 'stopped' });
  expect(result.cancelledOpacity).toBe(true); expect(result.remaining).toBe(0);
});

test('одна настройка движения для всех карточек, включая смену режима в открытой вкладке', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const media = await page.evaluateHandle(() => {
    const query = window.matchMedia.bind(window);
    const current = query('(prefers-reduced-motion: reduce)');
    let count = 0;
    window.matchMedia = input => {
      if (input.includes('prefers-reduced-motion')) count++;
      return query(input);
    };
    return {
      count: () => count,
      until: (reduce: boolean) => current.matches === reduce ? Promise.resolve() :
        new Promise<void>(resolve => current.addEventListener('change', () => resolve(), { once: true })),
    };
  });
  for (const mode of ['no-preference', 'reduce', 'no-preference'] as const) {
    const ready = await media.evaluateHandle((m, reduce) => ({ applied: m.until(reduce) }), mode === 'reduce');
    await page.emulateMedia({ reducedMotion: mode });
    await ready.evaluate(r => r.applied);
    await ready.dispose();
    const status = await page.evaluate(async () => {
      const { animate } = await import('/browser/.artifacts/motion-root.js');
      return Array.from({ length: 4 }, () => {
        const el = document.body.appendChild(document.createElement('div'));
        const run = animate(el, { x: 42 }, { duration: 600 });
        const state = run.state;
        run.finish();
        el.remove();
        return state;
      });
    });
    expect(status).toEqual(Array(4).fill(mode === 'reduce' ? 'finished' : 'running'));
  }
  expect(await media.evaluate(m => m.count())).toBe(1);
  await media.dispose();
});

for (const reduce of [false, true]) test(`компонент: список, события, значения и очистка (reduce=${reduce})`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' });
  const result = await page.evaluate(async reduce => {
    const { scope } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section'); root.innerHTML = '<button>Go</button>' + '<div class="item"></div>'.repeat(20); document.body.append(root);
    const area = scope(root); let calls = 0;
    area.on('button', 'click', () => { calls++; });
    const v = area.value(0); const scalar = v.animate(100, { duration: 1000 });
    const c = area.animate('.item', { x: [0, 100], opacity: [0, 1] }, { duration: 1000, stagger: 2 });
    root.querySelector('button')!.click();
    await Promise.resolve();
    const initial = root.getAnimations({ subtree: true }).length;
    area.dispose(); root.querySelector('button')!.click();
    await Promise.all([scalar.finished, c.finished]); await Promise.resolve();
    const effects = root.getAnimations({ subtree: true }).length;
    const late = area.animate('.missing[', { get x(): number { throw new Error('late read'); } });
    const outcome = await late.finished; root.remove();
    return { initial, calls, effects, disposed: area.disposed, outcome };
  }, reduce);
  expect(result.initial).toBe(reduce ? 0 : 40); expect(result.calls).toBe(1); expect(result.effects).toBe(0);
  expect(result.disposed).toBe(true); expect(result.outcome).toEqual({ status: 'stopped' });
});

test('Packed scope keeps a resizing card interactive when retargeted', async ({ page }) => {
  type RootCardWindow = Window & {
    __rootCard: {
      area: MotionScope;
      root: HTMLElement;
      card: HTMLElement;
      media: HTMLElement;
      input: HTMLInputElement;
      opening: [Playback, Playback];
      current?: [Playback, Playback];
      closing?: Playback;
      bounds(): number[][];
      clicks(): number;
    };
  };

  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.evaluate(async () => {
    const { scope } = await import('/browser/.artifacts/motion-root.js');
    document.body.innerHTML = `
      <div id="root" style="position:relative;width:720px;height:640px">
        <article id="card" style="position:absolute;left:0;top:50px;width:120px;height:80px">
          <div id="media" style="position:absolute;left:12px;top:12px;width:48px;height:48px"></div>
          <button id="action" style="position:absolute;left:0;bottom:0;width:48px">Action</button>
          <input id="title" value="alpha beta" style="position:absolute;left:54px;bottom:0;width:60px;box-sizing:border-box">
        </article>
      </div>`;
    const root = document.querySelector<HTMLElement>('#root')!;
    const card = document.querySelector<HTMLElement>('#card')!;
    const media = document.querySelector<HTMLElement>('#media')!;
    const input = document.querySelector<HTMLInputElement>('#title')!;
    const area = scope(root, { spring: { mass: 1, stiffness: 170, damping: 26 } });
    let count = 0;
    area.on('#action', 'click', () => { count++; });
    (window as unknown as RootCardWindow).__rootCard = {
      area, root, card, media, input, clicks: () => count,
      opening: [
        area.animate(card, { left: 40, top: 30, width: 360, height: 300 }),
        area.animate(media, { left: 40, top: 60, width: 200, height: 120 }),
      ],
      bounds() {
        const origin = root.getBoundingClientRect();
        return [card, media].map(node => {
          const box = node.getBoundingClientRect();
          return [box.x - origin.x, box.y - origin.y, box.width, box.height];
        });
      },
    };
  });

  await page.clock.runFor(64);
  const retarget = await page.evaluate(() => {
    const card = (window as unknown as RootCardWindow).__rootCard;
    card.input.focus();
    card.input.setSelectionRange(6, 10);
    const before = card.bounds();
    card.current = [
      card.area.animate(card.card, { left: 20, top: 50, width: 420, height: 360 }),
      card.area.animate(card.media, { left: 44, top: 80, width: 260, height: 160 }),
    ];
    return { before, after: card.bounds() };
  });
  for (const [index, from, to] of [[0, 120, 360], [1, 48, 200]] as const) {
    const before = retarget.before[index]!;
    expect(before[2]!, `live width of box ${index}`).toBeGreaterThan(from);
    expect(before[2]!, `width of box ${index} must not snap`).toBeLessThan(to);
    for (const [axis, previous] of before.entries())
      expect(Math.abs(retarget.after[index]![axis]! - previous)).toBeLessThanOrEqual(0.25);
  }

  await page.clock.runFor(16);
  const firstFrame = await page.evaluate(() => {
    const card = (window as unknown as RootCardWindow).__rootCard;
    return {
      bounds: card.bounds(), sameInput: document.querySelector('#title') === card.input,
      focused: document.activeElement === card.input, selection: [card.input.selectionStart, card.input.selectionEnd],
    };
  });
  expect(firstFrame).toMatchObject({ sameInput: true, focused: true, selection: [6, 10] });
  for (const index of [0, 1])
    expect(firstFrame.bounds[index]![2]!).toBeGreaterThan(retarget.after[index]![2]!);
  await page.clock.runFor(16);
  await page.keyboard.insertText('世界');
  await expect(page.locator('#title')).toHaveValue('alpha 世界');

  const action = page.locator('#action');
  const box = await action.boundingBox();
  expect(box).not.toBeNull();
  const point = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, point)).toBe('action');
  await page.mouse.click(point.x, point.y);
  await action.focus();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => (window as unknown as RootCardWindow).__rootCard.clicks())).toBe(2);

  const duration = await page.evaluate(() => Math.max(
    ...(window as unknown as RootCardWindow).__rootCard.current!.map(control => control.duration),
  ));
  await page.clock.runFor(Math.ceil(duration) + 64);
  const settled = await page.evaluate(async () => {
    const card = (window as unknown as RootCardWindow).__rootCard;
    const controls = [...card.opening, ...card.current!];
    return { bounds: card.bounds(), results: await Promise.all(controls.map(control => control.finished)) };
  });
  expect(settled.bounds).toEqual([[20, 50, 420, 360], [64, 130, 260, 160]]);
  for (const index of [0, 1]) {
    const width = firstFrame.bounds[index]![2]!;
    const travelled = width - retarget.after[index]![2]!;
    const remaining = settled.bounds[index]![2]! - width;
    expect(travelled, 'first-frame progress of box ' + index).toBeLessThan(remaining);
  }
  expect(settled.results.map(result => result.status)).toEqual(['stopped', 'stopped', 'finished', 'finished']);

  await page.evaluate(() => {
    const card = (window as unknown as RootCardWindow).__rootCard;
    card.closing = card.area.animate(card.card, { width: 120 });
  });
  await page.clock.runFor(32);
  const disposed = await page.evaluate(() => {
    const card = (window as unknown as RootCardWindow).__rootCard;
    const wasRunning = card.closing!.state;
    card.area.dispose();
    return { wasRunning, state: card.closing!.state, bounds: card.bounds() };
  });
  expect(disposed).toMatchObject({ wasRunning: 'running', state: 'stopped' });
  await page.clock.runFor(64);
  expect(await page.evaluate(() => {
    const card = (window as unknown as RootCardWindow).__rootCard;
    return { bounds: card.bounds(), effects: card.root.getAnimations({ subtree: true }).length };
  })).toEqual({ bounds: disposed.bounds, effects: 0 });
});

test('sequence: авторские массивы, относительное положение шагов и контролы', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { sequence } = await import('/browser/.artifacts/motion-root.js');
    const el = document.createElement('div'); el.style.cssText = 'width:240px;height:20px;opacity:0'; document.body.append(el);
    const c = sequence([
      [el, { x: [0, 100, -50, 0], width: [240, 300, 270, 360] }, { duration: 300, ease: 'linear' }],
      [el, { opacity: [0, 1] }, { at: '<', duration: 300, ease: 'linear' }],
      [el, { x: 200 }, { at: 400, duration: 200, ease: 'linear' }],
    ]);
    const sample = (t: number) => { c.pause(); c.seek(t); const style = getComputedStyle(el); return { t, x: new DOMMatrixReadOnly(style.transform).m41, width: Number.parseFloat(style.width), opacity: Number(style.opacity) }; };
    const rows = [100, 200, 150, 500, 50].map(sample); c.finish(); const outcome = await c.finished;
    const duration = c.duration; const remaining = el.getAnimations().length; el.remove(); return { rows, duration, outcome, remaining };
  });
  expect(result.duration).toBe(600);
  expect(result.rows.map(row => row.x)).toEqual([100, -50, 25, 100, 50]);
  expect(result.rows[0]!.width).toBe(300); expect(result.rows[3]!.width).toBe(360);
  expect(result.rows[0]!.opacity).toBeCloseTo(1 / 3, 3);
  expect(result.outcome).toEqual({ status: 'finished' }); expect(result.remaining).toBe(0);
});

test('sequence: 100 overlapping steps retain their own ends on the same native clock', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { sequence } = await import('/browser/.artifacts/motion-root.js');
    const nodes = Array.from({ length: 100 }, () => document.body.appendChild(document.createElement('div')));
    const steps = nodes.map((el, i) => [el, { x: [0, 100] }, { at: `start+=${i}`, duration: 200 + i, ease: 'linear' }] as const);
    const raf = window.requestAnimationFrame;
    let requests = 0;
    window.requestAnimationFrame = cb => { requests++; return raf.call(window, cb); };
    const run = sequence(['start', ...steps]);
    try {
      await Promise.resolve();
      const active = document.getAnimations().length;
      const errors: number[] = [];
      const check = (time: number) => errors.push(Math.max(...nodes.map((el, i) =>
        Math.abs(new DOMMatrixReadOnly(getComputedStyle(el).transform).m41 -
          100 * Math.max(0, Math.min(1, (time - i) / (200 + i)))))));
      for (const time of [350, 75, 300, 0]) {
        run.seek(time);
        check(time);
        run.pause();
        check(time);
        run.play();
      }
      const result = await run.finished;
      return { active, errors, requests, result, remaining: document.getAnimations().length };
    } finally { window.requestAnimationFrame = raf; run.stop(); for (const node of nodes) node.remove(); }
  });
  expect(result).toMatchObject({ active: 100, requests: 0, result: { status: 'finished' }, remaining: 0 });
  expect(Math.max(...result.errors)).toBeLessThan(.1);
});

test('sequence: the same clock drives native motion and layout on different elements', async ({ page }) => {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(60_000);
  const scene = await page.evaluateHandle(async () => {
    const { scope, playhead } = await import('/browser/.artifacts/motion-root.js');
    const root = document.body.appendChild(document.createElement('section'));
    const card = root.appendChild(document.createElement('div'));
    const bar = root.appendChild(document.createElement('div'));
    const area = scope(root, { duration: 1000, ease: 'linear' });
    const run = playhead(area.sequence([
      [card, { x: [0, 100] }], 'ready',
      [bar, { width: [10, 110] }, { at: 'ready-=900' }],
    ]));
    await Promise.resolve();
    const effect = card.getAnimations()[0]!;
    effect.pause(); await effect.ready; effect.currentTime = 520;
    return { root, area, run, pose: () => [run.time, new DOMMatrixReadOnly(getComputedStyle(card).transform).m41,
      Number.parseFloat(getComputedStyle(bar).width)] };
  });
  await page.clock.runFor(32);
  const result = await scene.evaluate(async ({ root, area, run, pose }) => {
    const moving = pose();
    run.pause(); const held = pose();
    run.seek(50); const before = pose();
    run.play(); area.dispose();
    return { moving, held, before, status: await run.finished, remaining: root.getAnimations({ subtree: true }).length };
  });
  expect(result).toEqual({ moving: [520, 52, 52], held: [520, 52, 52], before: [50, 5, 10],
    status: { status: 'stopped' }, remaining: 0 });
});

for (const oneAxis of [false, true]) test(`sequence: losing a native clock keeps the other channels together (one axis=${oneAxis})`, async ({ page }) => {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(60_000);
  const scene = await page.evaluateHandle(async oneAxis => {
    const { animate, sequence, playhead } = await import('/browser/.artifacts/motion-root.js');
    const card = () => document.body.appendChild(document.createElement('div'));
    const a = card(), bar = card(), b = card();
    const opts = { duration: 1000, ease: 'linear' } as const;
    const at = { ...opts, at: 0 };
    const run = playhead(sequence([
      [a, { x: [0, 100] }, at], [bar, { width: [0, 100] }, at],
      [b, oneAxis ? { x: [0, 100], y: [0, 100] } : { x: [0, 100] }, at],
    ]));
    await Promise.resolve();
    const effects = [a, b].map(node => node.getAnimations()[0]!);
    for (const effect of effects) effect.pause();
    await Promise.all(effects.map(effect => effect.ready));
    for (const effect of effects) effect.currentTime = 500;
    const pose = () => [run.time, new DOMMatrixReadOnly(getComputedStyle(a).transform).m41,
      parseFloat(getComputedStyle(bar).width), new DOMMatrixReadOnly(getComputedStyle(b).transform).m42];
    return { run, pose, replace: () => animate(b, { x: 200 }, opts) };
  }, oneAxis);
  await page.clock.runFor(32);
  const next = await scene.evaluateHandle(({ replace }) => replace());
  await page.clock.runFor(80);
  const result = await scene.evaluate(({ run, pose }, next) => {
    run.pause(); const paused = pose();
    run.timeScale = 2; next.seek(250); const moved = pose();
    run.seek(300); const rewound = pose();
    run.stop(); next.stop();
    return { paused, moved, rewound, remaining: document.getAnimations().length };
  }, next);
  const held = [500, 50, 50, oneAxis ? 50 : 0];
  expect(result).toEqual({ paused: held, moved: held, rewound: [300, 30, 30, oneAxis ? 30 : 0], remaining: 0 });
});

test('layout: изменение приложения выполняется один раз и служебные эффекты уходят', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { layout } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section'); root.style.cssText = 'width:120px;height:20px;background:blue'; document.body.append(root);
    let called = 0; const styles = document.querySelectorAll('style').length;
    const c = layout(root, () => { called++; root.style.width = '240px'; }, { duration: 80, ease: 'linear' });
    const outcome = await c.finished;
    const result = { called, width: getComputedStyle(root).width, outcome, state: c.state,
      styles: document.querySelectorAll('style').length - styles, name: root.style.viewTransitionName, effects: document.getAnimations().length };
    root.remove(); return result;
  });
  expect(result).toEqual({ called: 1, width: '240px', outcome: { status: 'finished' }, state: 'finished', styles: 0, name: '', effects: 0 });
});

test('layout: ошибка асинхронного обновления доступна потребителю и не оставляет стили', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { layout } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('div'); document.body.append(root); const count = document.querySelectorAll('style').length;
    const error = new Error('mutation error');
    const c = layout(root, async () => { throw error; }, { duration: 100 });
    let caught = false; try { await c.finished; } catch (e) { caught = e === error; }
    await new Promise(resolve => setTimeout(resolve, 0));
    const result = { caught, state: c.state, styles: document.querySelectorAll('style').length - count, name: root.style.viewTransitionName };
    root.remove(); return result;
  });
  expect(result).toEqual({ caught: true, state: 'failed', styles: 0, name: '' });
});

test('layout: пауза до готовности сохраняет snapshot до явного завершения', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { layout } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section'); root.style.cssText = 'width:80px;height:30px;background:blue'; document.body.append(root);
    const supported = typeof document.startViewTransition === 'function';
    const c = layout(root, () => { root.style.width = '320px'; }, { duration: 300, ease: 'linear' });
    c.pause();
    await new Promise(resolve => setTimeout(resolve, 600));
    const paused = c.state;
    const native = document.getAnimations().map(effect => ({ state: effect.playState, pseudo: (effect.effect as KeyframeEffect).pseudoElement }));
    c.seek(150); c.finish(); await c.finished;
    const after = document.getAnimations().length; root.remove(); return { supported, paused, native, after };
  });
  if (result.supported) {
    expect(result.paused).toBe('paused');
    expect(result.native.some(effect => effect.state === 'paused')).toBe(true);
  }
  expect(result.after).toBe(0);
});


for (const delay of [0, 80]) test(`layout сохраняет native длительность и задержку ${delay} мс`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const result = await page.evaluate(async delay => {
    const { layout } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section'); root.style.cssText = 'width:120px;height:30px;background:blue'; document.body.append(root);
    const original = document.startViewTransition;
    let transition: ViewTransition | undefined;
    if (original) document.startViewTransition = (...args: Parameters<typeof original>) => transition = original.apply(document, args);
    let run: ReturnType<typeof layout> | undefined;
    try {
      run = layout(root, () => { root.style.width = '240px'; }, { duration: 160, delay, ease: 'linear' });
      if (transition) await transition.ready;
      const name = root.style.viewTransitionName;
      const effect = document.getAnimations().find(effect => (effect.effect as KeyframeEffect).pseudoElement === `::view-transition-group(${name})`);
      const timing = effect?.effect!.getTiming();
      const atReady = typeof effect?.currentTime === 'number' ? effect.currentTime : 0;
      const began = performance.now();
      const outcome = await run.finished;
      return { supported: Boolean(transition), duration: run.duration, nativeDuration: timing?.duration, nativeDelay: timing?.delay,
        elapsed: performance.now() - began, atReady, outcome, remaining: document.getAnimations().length,
        name: root.style.viewTransitionName, width: getComputedStyle(root).width };
    } finally { document.startViewTransition = original; run?.stop(); root.remove(); }
  }, delay);
  expect(result.duration).toBe(160 + delay);
  if (result.supported) {
    expect(result.nativeDuration).toBe(160); expect(result.nativeDelay).toBe(delay);
    expect(result.elapsed + result.atReady).toBeGreaterThanOrEqual(160 + delay - 35);
  }
  expect(result.outcome).toEqual({ status: 'finished' }); expect(result.remaining).toBe(0);
  expect(result.name).toBe(''); expect(result.width).toBe('240px');
});
