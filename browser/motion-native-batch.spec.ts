import { expect, test } from './fixtures/harness';

test('Staggered spring targets share parsing and keep independent poses', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const items = Array.from({ length: 12 }, (_, i) => {
      const el = document.body.appendChild(document.createElement('div'));
      el.style.transform = `translateY(${i < 6 ? 8 : 13}px)`;
      return el;
    });
    const native = Element.prototype.animate, Keyframes = window.KeyframeEffect;
    let parses = 0;
    Element.prototype.animate = function (...args) { parses++; return native.apply(this, args); };
    window.KeyframeEffect = new Proxy(Keyframes, {
      construct(target, args, ctor) {
        if (args.length > 1) parses++;
        return Reflect.construct(target, args, ctor);
      },
    });
    try {
      const run = animate(items, { x: 200, opacity: .2 }, { delay: 10, stagger: 20 });
      const initialParses = parses;
      const effects = items.flatMap(el => el.getAnimations());
      const delays = effects.map(effect => effect.effect!.getTiming().delay);
      run.seek(170);
      const positions = items.map(el => {
        const style = getComputedStyle(el), m = new DOMMatrixReadOnly(style.transform);
        return [m.e, m.f, Number(style.opacity)];
      });
      const next = animate(items[3]!, { x: 340 });
      const handoff = new DOMMatrixReadOnly(getComputedStyle(items[3]!).transform).e;
      run.stop();
      const alive = items[3]!.getAnimations().length;
      next.finish();
      return { parses: initialParses, delays, positions, handoff, alive, distinct: new Set(effects).size,
        first: await run.finished, last: await next.finished,
        final: new DOMMatrixReadOnly(getComputedStyle(items[3]!).transform).e,
        remaining: items.flatMap(el => el.getAnimations()).length };
    } finally {
      Element.prototype.animate = native;
      window.KeyframeEffect = Keyframes;
      items.forEach(el => el.remove());
    }
  });
  // Two transform origins and one opacity curve. Each needs at most one initial
  // launch and one detached template, regardless of the number of siblings.
  expect(result.parses).toBeLessThanOrEqual(6);
  expect(result.distinct).toBe(24);
  expect(result.delays).toEqual(Array.from({ length: 24 }, (_, i) => 10 + 20 * Math.floor(i / 2)));
  for (const [i, pose] of result.positions.entries()) {
    expect(pose[1]).toBe(i < 6 ? 8 : 13);
    if (i >= 8) expect([pose[0], pose[2]]).toEqual([0, 1]);
    else {
      expect(pose[0]).toBeGreaterThan(result.positions[i + 1]![0]!);
      expect(pose[2]).toBeLessThan(result.positions[i + 1]![2]!);
    }
  }
  expect(result.handoff).toBeCloseTo(result.positions[3]![0]!, 2);
  expect(result.alive).toBe(1);
  expect(result.first.status).toBe('stopped');
  expect(result.last.status).toBe('finished');
  expect(result.final).toBe(340);
  expect(result.remaining).toBe(0);
});

test('Each target uses its own document timeline and independent keyframes', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const iframe = document.body.appendChild(document.createElement('iframe'));
    const other = iframe.contentDocument!;
    const items = [document, document, other, other].map(doc => doc.body.appendChild(doc.createElement('div')));
    const run = animate(items, { x: [0, 100] }, { duration: 1000, ease: 'linear' });
    try {
      const animations = items.map(el => el.getAnimations()[0]!);
      const ownership = animations.map((a, i) =>
        a.timeline === items[i]!.ownerDocument.timeline && (a.effect as KeyframeEffect).target === items[i]);
      for (const [i, animation] of animations.entries()) {
        animation.pause(); animation.currentTime = (i + 1) * 100;
      }
      const offsets = items.map(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).e);
      run.finish();
      return { ownership, offsets, outcome: await run.finished, remaining: items.flatMap(el => el.getAnimations()).length };
    } finally { run.stop(); items.forEach(el => el.remove()); iframe.remove(); }
  });
  expect(result.ownership).toEqual([true, true, true, true]);
  expect(result.offsets).toEqual([10, 20, 30, 40]);
  expect(result.outcome.status).toBe('finished');
  expect(result.remaining).toBe(0);
});

test('equal x plans keep each row and can hand off one card independently', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animate } = await import('/browser/.artifacts/motion-root.js');
    const cards = [0, 0, 7, 7, 0].map(y => {
      const card = document.body.appendChild(document.createElement('div'));
      card.style.transform = `translateY(${y}px)`;
      return card;
    });
    const running = animate(cards, { x: 300 }, { duration: 300, ease: 'linear' });
    running.seek(100);
    const next = animate(cards[2]!, { x: 500 });
    running.stop();
    next.finish();
    return cards.map(card => {
      const pose = new DOMMatrixReadOnly(getComputedStyle(card).transform);
      return [Math.round(pose.e), pose.f, card.getAnimations().length];
    });
  });
  expect(result).toEqual([[100, 0, 0], [100, 0, 0], [500, 7, 0], [100, 7, 0], [100, 0, 0]]);
});
