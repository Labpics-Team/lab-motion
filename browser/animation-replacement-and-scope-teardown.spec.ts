import { expect, test } from './fixtures/harness';

test('три переназначения opacity сохраняют одного владельца и непрерывную позу', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const element = document.createElement('div'); element.style.cssText = 'width:30px;height:30px;opacity:0'; document.body.append(element);
    const options = { duration: 1000, ease: 'linear' as const }, runs: ReturnType<typeof animate>[] = [];
    const effect = (): Animation => {
      const current = element.getAnimations();
      if (current.length !== 1) throw new Error(`Ожидается один native-эффект, получено ${current.length}`);
      return current[0]!;
    };
    try {
      const first = animate(element, { opacity: [0, 1] }, options); runs.push(first);
      await Promise.resolve();
      const a = effect(); a.pause(); a.currentTime = 200;
      const second = animate(element, { opacity: .8 }, options); runs.push(second);
      await Promise.resolve();
      const b = effect(); b.pause(); b.currentTime = 250;
      const before = Number(getComputedStyle(element).opacity);
      const third = animate(element, { opacity: .1 }, options); runs.push(third);
      await Promise.resolve();
      const c = effect(); c.pause(); c.currentTime = 0;
      const after = Number(getComputedStyle(element).opacity);
      if (second.state !== 'stopped') throw new Error('Предыдущий владелец не отозван');
      first.finish(); second.stop();
      const runningEffects = element.getAnimations().length, active = third.state;
      c.play(); await third.finished;
      return { before, after, runningEffects, active, outcomes: await Promise.all(runs.map(run => run.finished)),
        final: Number(getComputedStyle(element).opacity), remaining: element.getAnimations().length };
    } finally { for (const run of runs) run.stop(); element.remove(); }
  });
  expect(result.before).toBeCloseTo(.35, 4); expect(result.after).toBeCloseTo(result.before, 4);
  expect(result.runningEffects).toBe(1); expect(result.active).toBe('running');
  expect(result.outcomes).toEqual([{ status: 'stopped' }, { status: 'stopped' }, { status: 'finished' }]);
  expect(result.final).toBeCloseTo(.1, 5); expect(result.remaining).toBe(0);
});
test('A click between frames retargets from the painted width', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(async () => {
    const { scope } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section');
    root.innerHTML = '<button>Change target</button><article style="width:120px;height:80px"></article>';
    document.body.append(root);
    const card = root.querySelector('article')!, button = root.querySelector('button')!;
    const area = scope(root);
    const options = { duration: 1000, ease: 'linear' } as const;
    const opening = area.animate(card, { width: [120, 520] }, options);
    area.on(button, 'click', () => {
      const before = card.getBoundingClientRect().width;
      const next = area.animate(card, { width: 250 }, { ...options, duration: 600 });
      button.dataset.accepted = JSON.stringify({ before, after: card.getBoundingClientRect().width,
        opening: opening.state, next: next.state });
    });
  });
  const width = () => page.locator('article').evaluate(card => card.getBoundingClientRect().width);
  await page.clock.runFor(160);
  const painted = await width();
  await page.clock.runFor(8);
  expect(await width()).toBe(painted);
  expect(painted).toBeGreaterThan(120);
  const button = page.getByRole('button', { name: 'Change target' });
  const box = (await button.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect(JSON.parse((await button.getAttribute('data-accepted'))!)).toEqual({
    before: painted, after: painted, opening: 'stopped', next: 'running',
  });
  await page.clock.runFor(16);
  expect(await width()).toBeGreaterThan(painted);
  await page.clock.runFor(640);
  expect(await width()).toBe(250);
});

test('Seeking or finishing X keeps the visible Y until its own frame', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(async () => {
    const { scope } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section');
    root.innerHTML = '<button>Seek X</button><button>Finish X</button>' +
      '<article style="width:48px;height:48px;background:crimson"></article>' +
      '<aside style="width:48px;height:48px;background:navy"></aside>';
    document.body.append(root);
    const area = scope(root), card = root.querySelector('article')!, reference = root.querySelector('aside')!;
    const ease = (phase: number) => phase;
    const x = area.animate(card, { x: [0, 100] }, { duration: 1000, ease });
    for (const element of [card, reference]) area.animate(element, { y: [0, 200] }, { duration: 2000, ease });
    for (const [i, button] of [...root.querySelectorAll('button')].entries()) area.on(button, 'click', () => {
      if (i === 0) x.seek(500); else x.finish();
      button.dataset.accepted = x.state;
    });
  });
  const pose = () => page.evaluate(() => {
    const matrix = (tag: string) => new DOMMatrixReadOnly(getComputedStyle(document.querySelector(tag)!).transform);
    const card = matrix('article');
    return { x: card.m41, y: card.m42, reference: matrix('aside').m42 };
  });
  const click = async (name: string) => {
    const button = page.getByRole('button', { name });
    const box = (await button.boundingBox())!;
    // The paused clock leaves this real click between two scheduled paints.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    return button.getAttribute('data-accepted');
  };
  await page.clock.runFor(160);
  const beforeSeek = await pose();
  expect(beforeSeek.y).toBeGreaterThan(0);
  await page.clock.runFor(8);
  expect(await click('Seek X')).toBe('running');
  const seek = await pose();
  await page.clock.runFor(16);
  const beforeFinish = await pose();
  expect(await click('Finish X')).toBe('finished');
  const finish = await pose();
  expect(seek).toEqual({ x: 50, y: beforeSeek.y, reference: beforeSeek.y });
  expect(beforeFinish.y).toBeGreaterThan(beforeSeek.y);
  expect(finish).toEqual({ x: 100, y: beforeFinish.y, reference: beforeFinish.y });
  await page.clock.runFor(1816);
  expect(await pose()).toEqual({ x: 100, y: 200, reference: 200 });
});

test('A rejected CSS write keeps the browser’s last accepted rotation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const rows = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const options = { duration: 1000, ease: (phase: number) => phase };
    return Promise.all([false, true].map(async external => {
      const card = document.createElement('article');
      card.style.cssText = 'width:48px;height:48px;background:crimson';
      document.body.append(card);
      const first = animate(card, { x: [0, 100], rotate: [0, 900] }, options);
      first.pause(); first.seek(400);
      if (external) card.style.transform = 'translate(60px) rotate(90deg)';
      const pose = () => {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(card).transform);
        return [matrix.m41, matrix.a];
      };
      const before = pose(), failure = new Error('Rejected transform');
      Object.defineProperty(card.style, 'setProperty', { configurable: true, value: () => { throw failure; } });
      let rejected = false;
      try { first.seek(500); } catch (error) { rejected = error === failure; }
      rejected &&= await first.finished.then(() => false, error => error === failure);
      Reflect.deleteProperty(card.style, 'setProperty');
      const next = animate(card, { x: 0, rotate: 720 }, options);
      const start = pose();
      next.seek(500); const half = pose();
      next.finish(); card.remove();
      return { before, start, half, rejected };
    }));
  });
  for (const row of rows) {
    expect(row.rejected).toBe(true);
    expect(row.start).toEqual(row.before);
  }
  expect(rows[0]!.half).toEqual([20, -1]); // 360° → 720°; not a new half-turn from 0°.
  expect(rows[1]!.half[0]).toBe(30);
  expect(rows[1]!.half[1]).toBeCloseTo(Math.SQRT1_2, 5); // The external 90° really is the origin.
});

test('область снимает DOM-listener с однажды прочитанным capture', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { scope } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section'), button = document.createElement('button'); root.append(button); document.body.append(root);
    const area = scope(root); let reads = 0, calls = 0;
    try {
      const off = area.on(button, 'click', () => { calls++; }, { get capture() { return ++reads === 1; } });
      button.click(); const before = calls; off(); button.click(); area.dispose(); button.click();
      return { reads, before, after: calls, disposed: area.disposed };
    } finally { area.dispose(); root.remove(); }
  });
  expect(result).toEqual({ reads: 1, before: 1, after: 1, disposed: true });
});


test('пример подключения из документации запускает повтор и освобождает компонент', async ({ page }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const initial = await page.evaluate(async () => {
    const { mountMotion } = await import('/browser/.artifacts/motion-root.js');
    const root = document.createElement('section') as HTMLElement & { dispose(): void; mount(): void };
    root.id = 'motion-recipe';
    root.innerHTML = '<button data-replay>Повтор</button><div class="item"></div><div class="item"></div>';
    document.body.append(root);
    root.mount = () => { root.dispose = mountMotion(root); };
    root.mount();
    await Promise.resolve();
    return root.getAnimations({ subtree: true }).length;
  });
  await page.locator('#motion-recipe button').press('Enter');
  await page.clock.runFor(80);
  const moved = await page.evaluate(() => {
    const root = document.getElementById('motion-recipe')! as HTMLElement & { dispose(): void };
    const x = new DOMMatrixReadOnly(getComputedStyle(root.querySelector('.item')!).transform).m41;
    root.dispose();
    // Stop материализует положение на текущую миллисекунду между rAF-кадрами.
    const stopped = new DOMMatrixReadOnly(getComputedStyle(root.querySelector('.item')!).transform).m41;
    root.querySelector('button')!.click();
    return { before: x, stopped };
  });
  await page.clock.runFor(80);
  const after = await page.evaluate(async () => {
    const root = document.getElementById('motion-recipe')! as HTMLElement & { dispose(): void; mount(): void };
    const item = root.querySelector('.item')!;
    const x = new DOMMatrixReadOnly(getComputedStyle(item).transform).m41;
    const remaining = root.getAnimations({ subtree: true }).length;
    root.mount();
    await Promise.resolve();
    const remounted = item.getAnimations().length;
    item.remove(); root.dispose(); root.remove();
    return { x, remaining, remounted, detached: item.getAnimations().length };
  });
  expect(initial).toBeGreaterThan(0); expect(Math.abs(moved.before)).toBeGreaterThan(.1);
  expect(after.x).toBeCloseTo(moved.stopped, 5); expect(after.remaining).toBe(0);
  expect(after.remounted).toBeGreaterThan(0); expect(after.detached).toBe(0);
});
