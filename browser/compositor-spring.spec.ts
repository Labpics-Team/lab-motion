/**
 * Реальная compositor-Animation сверяется с независимым интегрированием ОДУ.
 * Численный оракул не использует аналитический солвер или сэмплер пакета;
 * общая ошибка compiler/reader поэтому не становится эталоном.
 *
 * Обоснование допуска: linear()-строка — кусочно-линейная реконструкция кривой с
 * бюджетом ошибки tolerance (DEFAULT_TOLERANCE = 1/400 в единицах прогресса). При
 * амплитуде A(px) reconstruction-budget = A/400 px; браузер добавляет суб-пиксельное
 * округление matrix(). Порог берём с запасом ×2 к бюджету + 0.1px на округление —
 * это ПРЕДСКАЗАНИЕ теории ошибки, а не подгонка.
 *
 * Детерминизм: семплирование через Animation.currentTime (pause + явный
 * currentTime, document.timeline — виртуальные часы). Ни sleep, ни rAF, ни замера
 * стены времени в ассерте.
 */

import { expect, test } from './fixtures/harness';
import { integrateSpringPositions } from './fixtures/spring-ode';

/** Парсит translateX из computed 'matrix(a,b,c,d,e,f)' (e = tx). */
function txOf(matrix: string): number {
  const m = matrix.match(/matrix\(([^)]+)\)/);
  if (!m) return matrix === 'none' ? 0 : NaN;
  const parts = m[1].split(',').map((s) => Number(s.trim()));
  return parts[4];
}

const cases = [
  { mass: 1, stiffness: 180, damping: 12 },
  { mass: 1, stiffness: 100, damping: 20 },
  { mass: 1, stiffness: 100, damping: 30 },
  { mass: 2, stiffness: 50, damping: 12 },
].flatMap((spring) => [0, 6].map((v0) => ({ spring, v0 })));

for (const { spring, v0 } of cases) {
  test(`compositor соответствует ОДУ: k=${spring.stiffness}, c=${spring.damping}, v0=${v0}`, async ({
    page,
  }) => {
    const from = 0;
    const to = 200;

    const samples = await page.evaluate(
      async ({ spring, from, to, v0 }) => {
        const compositor = await import('/dist/compositor/index.js');
        const plan = compositor.compileSpringPlan({
          spring,
          property: 'transform',
          from,
          to,
          v0,
          format: (v: number) => `translateX(${v}px)`,
        });

        const el = document.createElement('div');
        el.style.position = 'absolute';
        el.style.width = '10px';
        el.style.height = '10px';
        document.body.appendChild(el);

        const anim = el.animate(plan.keyframes, {
          duration: plan.duration,
          easing: plan.easing,
          iterations: plan.iterations,
          fill: plan.fill as FillMode,
          composite: plan.composite as CompositeOperation,
        });
        anim.pause(); // виртуальные часы: значение читаем по currentTime

        const durMs = plan.duration;
        const fractions = [0, 0.1, 0.25, 0.5, 0.75, 1];
        const out: { tMs: number; observed: string }[] = [];
        for (const f of fractions) {
          const tMs = f * durMs;
          anim.currentTime = tMs;
          const observed = getComputedStyle(el).transform;
          out.push({ tMs, observed });
        }
        anim.cancel();
        el.remove();
        return { durMs, samples: out };
      },
      { spring, from, to, v0 },
    );

    const amplitude = Math.abs(to - from);
    // Теоретический порог: ×2 reconstruction-budget + 0.1px matrix-округление.
    const budget = (amplitude / 400) * 2 + 0.1;

    const normalized = integrateSpringPositions(spring, v0, samples.samples.map(({ tMs }) => tMs / 1000));
    for (const [index, s] of samples.samples.entries()) {
      const observed = txOf(s.observed);
      const expected = from + (to - from) * normalized[index]!;
      expect(Number.isFinite(observed), `tx не число при t=${s.tMs}: ${s.observed}`).toBe(true);
      expect(
        Math.abs(observed - expected),
        `t=${s.tMs}ms observed=${observed} ode=${expected} budget=${budget}`,
      ).toBeLessThanOrEqual(budget);
    }

    // Края точны: старт = from, финал (fill:both, currentTime=duration) = to.
    const first = txOf(samples.samples[0]!.observed);
    const last = txOf(samples.samples.at(-1)!.observed);
    expect(Math.abs(first - from)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(last - to)).toBeLessThanOrEqual(0.05);
  });
}

test('underdamped-пружина реально уходит в overshoot за to (наблюдаемо у движка)', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const compositor = await import('/dist/compositor/index.js');
    const spring = { mass: 1, stiffness: 220, damping: 8 }; // сильный overshoot
    const from = 0;
    const to = 100;
    const plan = compositor.compileSpringPlan({
      spring,
      property: 'transform',
      from,
      to,
      format: (v: number) => `translateX(${v}px)`,
    });
    const el = document.createElement('div');
    el.style.position = 'absolute';
    document.body.appendChild(el);
    const anim = el.animate(plan.keyframes, {
      duration: plan.duration,
      easing: plan.easing,
      fill: 'both',
    });
    anim.pause();
    // Плотный скан по времени: ищем максимум наблюдаемого translateX (шаг мелкий —
    // апекс overshoot острый, грубый шаг занизил бы наблюдаемый пик).
    let observedMax = -Infinity;
    const steps = 2000;
    for (let i = 0; i <= steps; i++) {
      anim.currentTime = (i / steps) * plan.duration;
      const m = getComputedStyle(el).transform.match(/matrix\(([^)]+)\)/);
      const tx = m ? Number(m[1].split(',')[4]) : 0;
      if (tx > observedMax) observedMax = tx;
    }
    anim.cancel();
    el.remove();
    return { observedMax, to };
  });
  // При v0=0 первый максимум ОДУ достигается в π/√(k/m − (c/2m)²).
  const alpha = 4;
  const omega = Math.sqrt(220 - alpha * alpha);
  const expectedMax = 100 * (1 + Math.exp(-alpha * Math.PI / omega));
  expect(r.observedMax).toBeGreaterThan(r.to);
  expect(Math.abs(r.observedMax - expectedMax)).toBeLessThanOrEqual(1.0);
});

test('production-план выбирает residency-safe форму для каждого движка', async ({
  page,
  browserName,
}) => {
  const result = await page.evaluate(async () => {
    const { CompositorSpring } = await import('/dist/compositor/index.js');
    const el = document.createElement('div');
    document.body.appendChild(el);
    const spring = new CompositorSpring({
      spring: { mass: 1, stiffness: 220, damping: 8 },
      property: 'opacity',
      from: 0,
      to: 1,
      target: el,
    });
    spring.start();
    const animation = el.getAnimations()[0]!;
    const effect = animation.effect as KeyframeEffect;
    const frames = effect.getKeyframes();
    const timing = effect.getTiming();
    const offsets = frames.map((frame) => frame.computedOffset);
    spring.destroy();
    el.remove();
    return {
      count: frames.length,
      easing: timing.easing,
      offsets,
      vendor: navigator.vendor,
      userAgent: navigator.userAgent,
    };
  });

  expect(result.offsets[0]).toBe(0);
  expect(result.offsets.at(-1)).toBe(1);
  for (let i = 1; i < result.offsets.length; i++) {
    expect(result.offsets[i]!).toBeGreaterThan(result.offsets[i - 1]!);
  }
  if (browserName === 'webkit') {
    expect(result.vendor).toContain('Apple');
    expect(result.userAgent).toContain('AppleWebKit');
    expect(result.count).toBeGreaterThan(2);
    expect(result.easing).toBe('linear');
  } else {
    expect(result.count).toBe(2);
    expect(String(result.easing).startsWith('linear(')).toBe(true);
  }
});

test('шторка сохраняет импульс при развороте и остаётся до конца повторного закрытия', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { createCompositorFollow } = await import('/dist/compositor/follow/index.js');
    const { createPresenceTransition } = await import('/dist/presence/index.js');
    const { springCSS } = await import('/dist/compositor/index.js');
    const el = document.body.appendChild(document.createElement('div'));
    const spring = { response: 420, bounce: .2 };
    const sheet = createCompositorFollow({
      spring, property: 'transform', target: el, from: 400, to: 0,
      format: (y: number) => `translateY(${y}px)`,
      apply: (value: string | number) => { el.style.transform = String(value); },
    });
    let gone = 0;
    const visibility = createPresenceTransition({
      enter() { sheet.retarget(0); return sheet; },
      exit() { sheet.retarget(400); return sheet; },
      onGone() { gone++; },
    });
    const read = () => new DOMMatrix(getComputedStyle(el).transform).m42;
    // Take the input on a real document frame. During initial navigation the
    // timeline may still be unresolved, particularly in a new Firefox tab.
    await new Promise(resolve => requestAnimationFrame(resolve));
    const opening = visibility.setPresent(true);
    const first = el.getAnimations()[0]!;
    first.currentTime = 70;
    const before = read();
    const now = document.timeline.currentTime;
    const closing = visibility.setPresent(false);
    const replacement = el.getAnimations()[0]!;
    const visible = read();
    // Время старта задано до возврата из retarget. Без этого браузер
    // примет следующий кадр за нулевой и повторит старое положение.
    const start = replacement.startTime;
    // Firefox округляет два чтения часов независимо (319.86 и 319.84 мс).
    // Ждущий play() — реальная ошибка даже при одинаковых отсчётах.
    const anchored = !replacement.pending && replacement.timeline === document.timeline
      && start != null && now != null && Math.abs(Number(start) - Number(now)) < .1;
    // Compare the two curves at the exact handoff time as well. The live
    // sample above can already be ~0.05px ahead at the spring's current speed.
    replacement.currentTime = 0;
    const after = read();
    replacement.currentTime = 16;
    const next = read();
    const held = sheet.beginFollow({ timeStamp: 86 });
    const interrupted = [(await opening).status, (await closing).status, gone];
    sheet.follow(160, { timeStamp: 130 });
    const final = visibility.setPresent(false);
    el.getAnimations()[0]!.finish();
    const closed = [(await final).status, sheet.value, read(), gone];
    visibility.destroy();
    sheet.destroy();
    el.remove();
    return { before, visible, after, next, held, interrupted, closed,
      now, start, anchored,
      css: CSS.supports('transition', 'transform ' + springCSS(spring)) };
  });
  expect(result.css).toBe(true);
  expect(result.anchored, JSON.stringify(result)).toBe(true);
  expect(Math.abs(result.visible - result.before)).toBeLessThan(.1);
  expect(result.after).toBeCloseTo(result.before, 1);
  expect(result.next).toBeLessThan(result.after);
  expect(result.held).toBeCloseTo(result.next, 1);
  expect(result.interrupted).toEqual(['superseded', 'superseded', 0]);
  expect(result.closed).toEqual(['finished', 400, 400, 1]);
});
