import { expect, test } from './fixtures/harness';

test('reveal uses the live CSS endpoint without leaving a style or a running effect', async ({ page }) => {
  await page.setContent('<style>.card { opacity:.6; translate:160px 120px; transform:rotate(8deg) }</style><div class="card"></div><div class="card"></div>');
  const state = await page.evaluate(async () => {
    const { reveal } = await import('/dist/motion/index.js');
    const cards = [...document.querySelectorAll<HTMLElement>('.card')];
    const entry = reveal('.card', { stagger: 35 });
    const effects = cards.map(card => card.getAnimations()[0]!);
    for (const a of effects) { a.pause(); a.currentTime = 20; }
    const first = getComputedStyle(cards[0]!);
    const second = getComputedStyle(cards[1]!);
    const visible = [Number(first.opacity), Number(second.opacity)];
    const delayed = second.translate;
    const delays = effects.map(a => a.effect!.getTiming().delay);
    cards[0]!.className = '';
    for (const a of effects) a.finish();
    const result = await entry.finished;
    return {
      delays, visible, delayed, result, live: document.getAnimations().length,
      opacity: cards.map(card => Number(getComputedStyle(card).opacity)),
      inline: cards.map(card => card.style.cssText),
    };
  });
  expect(state.delays).toEqual([0, 35]);
  expect(state.visible[0]).toBeGreaterThan(0);
  expect(state.visible[1]).toBe(0);
  expect(state.delayed).toBe('160px 132px');
  expect(state.opacity).toEqual([1, .6]);
  expect(state.inline).toEqual(['', '']);
  expect(state.live).toBe(0);
  expect(state.result.status).toBe('finished');
});

test('replacing one card or disposing a list never cancels the next reveal', async ({ page }) => {
  const outcome = await page.evaluate(async () => {
    const { reveal } = await import('/dist/motion/index.js');
    const a = document.createElement('div'), b = document.createElement('div');
    document.body.append(a, b);
    const old = reveal([a, a, b]);
    const counts = [a.getAnimations().length, b.getAnimations().length];
    const next = reveal(a);
    old.dispose();
    old.dispose();
    const first = await old.finished;
    const count = document.getAnimations().length;
    next.dispose();
    const second = await next.finished;
    const empty = await reveal('.missing').finished;
    return { counts, count, first, second, empty, live: document.getAnimations().length };
  });
  expect(outcome).toEqual({
    counts: [1, 1], count: 1, first: { status: 'stopped' }, second: { status: 'stopped' },
    empty: { status: 'finished' }, live: 0,
  });
});

test('reveal leaves reduced-motion content visible immediately, even with stagger', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const result = await page.evaluate(async () => {
    const { reveal } = await import('/dist/motion/index.js');
    const list = [document.createElement('div'), document.createElement('div')];
    document.body.append(...list);
    const run = reveal(list, { stagger: 1000 });
    return [document.getAnimations().length, (await run.finished).status];
  });
  expect(result).toEqual([0, 'finished']);
});

test('a dense list keeps the live endpoint and each card can restart independently', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { reveal } = await import('/dist/motion/index.js');
    const cards = Array.from({ length: 100 }, () => document.body.appendChild(document.createElement('div')));
    const first = cards[0]!, last = cards.at(-1)!;
    const batch = reveal(cards);
    const start = [getComputedStyle(first).opacity, document.getAnimations().length];
    await new Promise(requestAnimationFrame);
    const next = reveal(first);
    const interrupted = getComputedStyle(first).opacity;
    batch.dispose();
    const status = (await batch.finished).status;
    const after = [first.getAnimations().length, last.style.opacity, last.style.translate];
    next.dispose();
    const replay = reveal(cards);
    last.className = 'final';
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = '.final { opacity: .8; translate: 10px 20px; }';
    const final = (await replay.finished).status;
    return {
      start, interrupted, status, after, final, opacity: getComputedStyle(last).opacity,
      translate: getComputedStyle(last).translate, retained: cards.some(el => el.style.opacity || el.style.translate),
    };
  });
  expect(result).toEqual({
    start: ['0', 100], interrupted: '0', status: 'stopped', after: [1, '', ''],
    final: 'finished', opacity: '0.8', translate: '10px 20px', retained: false,
  });
});

test('a custom CSS pose survives a large reveal and failed calls do not cancel it', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { reveal } = await import('/dist/motion/index.js');
    const cards = Array.from({ length: 100 }, () => document.body.appendChild(document.createElement('div')));
    const card = cards[50]!;
    card.style.cssText = 'opacity:.6;translate:160px 120px';
    const before = card.style.cssText;
    const batch = reveal(cards);
    let rejected = 0;
    for (const invalid of [
      () => reveal(cards, { stagger: -1 }),
      () => reveal(cards, { y: NaN }),
      () => reveal(cards, { stagger: Number.MAX_VALUE }),
      () => reveal([card, {} as Element]),
    ]) {
      try { invalid(); } catch { rejected++; }
    }
    const count = document.getAnimations().length;
    batch.dispose();
    return { rejected, count, restored: before === card.style.cssText, status: (await batch.finished).status };
  });
  expect(result).toEqual({ rejected: 4, count: 100, restored: true, status: 'stopped' });
});

test('reveal never writes over a change made by the application during the entrance', async ({ page }) => {
  const cases = await page.evaluate(async () => {
    const { reveal } = await import('/dist/motion/index.js');
    return Promise.all([63, 64].map(async count => {
      const row = document.body.appendChild(document.createElement('main'));
      const cards = Array.from({ length: count }, () => row.appendChild(document.createElement('div')));
      const run = reveal(row.children);
      for (const card of cards) {
        card.style.opacity = '0.4';
        card.style.translate = '26px';
      }
      await new Promise(requestAnimationFrame);
      const ok = () => cards.every(c => c.style.opacity === '0.4' && c.style.translate === '26px');
      const during = ok();
      if (count === 63) run.dispose();
      const { status } = await run.finished;
      const visible = cards.every(card => {
        const css = getComputedStyle(card);
        return css.opacity === '0.4' && css.translate === '26px' && !card.getAnimations().length;
      });
      return [during, status, ok() && visible];
    }));
  });
  expect(cases).toEqual([[true, 'stopped', true], [true, 'finished', true]]);
});

test('a shifted card keeps its CSS offset without forcing the rest of the list into additive compositing', async ({ page }) => {
  await page.setContent('<style>div:first-child{translate: 40px 30px}</style><div></div><div></div>');
  const state = await page.evaluate(async () => {
    const { reveal } = await import('/dist/motion/index.js');
    const cards = document.querySelectorAll('div');
    const list = reveal(cards, { y: 18 });
    const output = [...cards].map(el => {
      const effect = el.getAnimations()[0]!;
      effect.pause();
      effect.currentTime = 0;
      const style = getComputedStyle(el);
      return {
        start: style.translate,
        compositing: (effect.effect as KeyframeEffect).getKeyframes().some(frame => frame.composite === 'add'),
      };
    });
    list.dispose();
    return output;
  });
  expect(state[0]!.start).toBe('40px 48px');
  expect(state[1]).toEqual({ start: '0px 18px', compositing: false });
});
