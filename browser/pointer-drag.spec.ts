import { expect, test } from './fixtures/harness';

test('drag следует за РЕАЛЬНЫМ указателем при активном setPointerCapture', async ({ page }) => {
  await page.evaluate(async () => {
    const { createDrag } = await import('/dist/gestures/index.js');
    const el = document.createElement('div');
    el.id = 'pad';
    el.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;touch-action:none;';
    document.body.appendChild(el);

    const w = window as unknown as {
      __drag: ReturnType<typeof createDrag>;
      __captured: boolean;
      __hadCapture: boolean;
    };
    const drag = createDrag({ inertia: false });
    w.__drag = drag;
    w.__captured = false;
    w.__hadCapture = false;
    const { bindPointer } = await import('/dist/motion/index.js');
    bindPointer(el, drag);
    el.addEventListener('pointerdown', e => { w.__captured = el.hasPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', e => {
      if (el.hasPointerCapture(e.pointerId)) w.__hadCapture = true;
    });
  });

  await page.mouse.move(10, 10);
  await page.mouse.down();
  await page.mouse.move(60, 40);
  await page.mouse.move(90, 70);

  const mid = await page.evaluate(() => {
    const w = window as unknown as {
      __drag: { x: number; y: number; dragging: boolean };
      __captured: boolean;
      __hadCapture: boolean;
    };
    return { x: w.__drag.x, y: w.__drag.y, dragging: w.__drag.dragging, captured: w.__captured, hadCapture: w.__hadCapture };
  });

  await page.mouse.up();

  expect(mid.captured).toBe(true); // capture реально установлен на активном указателе
  expect(mid.hadCapture).toBe(true); // события шли через захваченный элемент
  expect(mid.dragging).toBe(true);
  // От (10,10) к (90,70): смещение (80,60) от старта 0.
  expect(Math.abs(mid.x - 80)).toBeLessThanOrEqual(0.001);
  expect(Math.abs(mid.y - 60)).toBeLessThanOrEqual(0.001);
});

test('pointercancel: перехват указателя → drag оседает в клампнутую точку, onRest', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { createDrag } = await import('/dist/gestures/index.js');
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;touch-action:none;';
    document.body.appendChild(el);

    let restAt: { x: number; y: number } | null = null;
    const drag = createDrag({
      bounds: { x: { min: 0, max: 100 } },
      rubberBand: 0.5,
      inertia: false,
      onRest: (x, y) => (restAt = { x, y }),
    });
    const { bindPointer } = await import('/dist/motion/index.js');
    // Chromium может принять запрос на захват без фактического захвата.
    el.setPointerCapture = () => {};
    const binding = bindPointer(el, drag);
    const fire = (type: string, x: number) =>
      (type === 'pointerdown' ? el : document.body).dispatchEvent(new PointerEvent(type, {
        pointerId: 1, clientX: x, buttons: type === 'pointercancel' ? 0 : 1, isPrimary: true,
      }));

    fire('pointerdown', 0);
    fire('pointermove', 150); // тянем ЗА границу (max=100) → rubber-band за 100
    const duringDrag = drag.x;

    // Реальное событие перехвата указателя (скролл/системный жест забрал pointer).
    fire('pointercancel', 150);
    const afterCancel = drag.x;

    binding.dispose();
    el.remove();
    return { duringDrag, afterCancel, restAt, dragging: drag.dragging };
  });

  // Под пальцем за границей — rubber-band выводит дальше max.
  expect(r.duringDrag).toBeGreaterThan(100);
  // После перехвата — жёсткий клэмп на границу и оседание.
  expect(Math.abs(r.afterCancel - 100)).toBeLessThanOrEqual(0.001);
  expect(r.restAt).not.toBeNull();
  expect(Math.abs((r.restAt as unknown as { x: number }).x - 100)).toBeLessThanOrEqual(0.001);
  expect(r.dragging).toBe(false);
});

test('новый жест не зависит от того, как закончился предыдущий', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { bindPointer } = await import('/dist/motion/index.js');
    const { createDrag } = await import('/dist/gestures/index.js');
    const button = document.body.appendChild(document.createElement('button'));
    button.style.setProperty('touch-action', 'none', 'important');
    button.setPointerCapture = () => {};
    const drag = createDrag({ axis: 'x', inertia: false });
    const first = bindPointer(button, drag);
    const send = (type: string, clientX: number, buttons = 1, pointerId = 1) =>
      (type === 'pointerdown' ? button : document.body).dispatchEvent(new PointerEvent(type, {
        pointerId, isPrimary: true, clientX, buttons,
      }));
    const tracking = () => [drag.x, drag.dragging, first.active];
    const axis = button.style.touchAction;
    send('pointerdown', 0);
    send('pointermove', 60);
    send('pointermove', -300, 2);
    const right = tracking();
    send('pointerdown', 120);
    send('pointerup', 160, 0);
    const fast = tracking();
    send('pointerdown', 400);
    send('pointermove', 425);
    send('pointerdown', 500, 1, 2);
    send('pointermove', 700, 1, 1);
    send('pointermove', 510, 1, 2);
    const next = tracking();
    const replacement = bindPointer(button, drag);
    first.dispose();
    send('pointerdown', 800);
    send('pointermove', 825);
    const after = [drag.x, first.signal.aborted, replacement.active];
    replacement.dispose();
    send('pointermove', 855);
    return { axis, right, fast, next, after, end: tracking(), reset: button.style.touchAction,
      priority: button.style.getPropertyPriority('touch-action') };
  });
  expect(result).toEqual({
    axis: 'pan-y pinch-zoom', right: [60, false, false], fast: [100, false, false],
    next: [135, true, true], after: [160, true, true], end: [160, false, false],
    reset: 'none', priority: 'important',
  });
});

test('dispose во время броска гасит уже запланированный кадр', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { bindPointer } = await import('/dist/motion/index.js');
    const { createDrag } = await import('/dist/gestures/index.js');
    const button = document.body.appendChild(document.createElement('button'));
    button.setPointerCapture = () => {};
    const frames: Array<(time: number) => void> = [];
    let writes = 0;
    const drag = createDrag({
      requestFrame: cb => frames.push(cb),
      onStep() { writes++; },
    });
    const input = bindPointer(button, drag);
    for (const [i, type] of ['pointerdown', 'pointermove', 'pointerup'].entries()) {
      const e = new PointerEvent(type, { isPrimary: true, clientX: 40 * i, buttons: i < 2 ? 1 : 0 });
      Object.defineProperty(e, 'timeStamp', { value: 30 * i });
      button.dispatchEvent(e);
    }
    const before = drag.gliding;
    input.dispose();
    const count = writes;
    frames.forEach(cb => cb(80));
    return { before, after: drag.gliding, writes: writes - count };
  });
  expect(result).toEqual({ before: true, after: false, writes: 0 });
});

test('сама привязка даёт инерции часы окна и системную настройку движения', async ({ page }) => {
  await page.setContent('<button>Drag</button>');
  for (const reduced of [false, true]) {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const result = await page.evaluate(async () => {
      const { bindPointer } = await import('/dist/motion/index.js');
      const { createDrag } = await import('/dist/gestures/index.js');
      const el = document.querySelector('button')!;
      el.setPointerCapture = () => {};
      const drag = createDrag({ axis: 'x', bounds: { x: { min: 0, max: 300 } } });
      const binding = bindPointer(el, drag);
      for (const [i, type] of ['pointerdown', 'pointermove', 'pointerup'].entries()) {
        const e = new PointerEvent(type, { isPrimary: true, clientX: 40 * i, buttons: i < 2 ? 1 : 0 });
        Object.defineProperty(e, 'timeStamp', { value: 30 * i });
        el.dispatchEvent(e);
      }
      const gliding = drag.gliding;
      const release = drag.x;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const next = drag.x;
      binding.dispose();
      return { gliding, release, next };
    });
    expect(result.gliding).toBe(!reduced);
    if (reduced) expect(result.release).toBe(result.next);
    else expect(result.next).toBeGreaterThan(result.release);
  }
});

test('вложенная ручка принимает жест первой и может уступить его родителю', async ({ page }) => {
  await page.setContent('<section><button style="width:160px;height:120px">Card</button></section>');
  await page.evaluate(async () => {
    const { bindPointer } = await import('/dist/motion/index.js');
    const { createDrag } = await import('/dist/gestures/index.js');
    const panel = document.querySelector('section')!, card = document.querySelector('button')!;
    const child = createDrag({ axis: 'x', inertia: false, onStep(x) { card.dataset.x = String(x); } });
    bindPointer(panel, createDrag({ axis: 'y', inertia: false, onStep(_x, y) { panel.dataset.y = String(y); } }));
    bindPointer(card, {
      ...child,
      pointerDown(p) {
        if (card.hasAttribute('data-pass')) return false;
        child.pointerDown(p);
      },
    });
    document.title = '';
    document.addEventListener('pointerdown', () => { document.title += 'x'; });
  });
  const drag = async () => {
    await page.mouse.move(20, 20);
    await page.mouse.down();
    await page.mouse.move(80, 50);
    await page.mouse.up();
  };
  await drag();
  expect(await page.locator('section').getAttribute('data-y')).toBeNull();
  expect(await page.locator('button').getAttribute('data-x')).toBe('60');
  await page.locator('button').evaluate(el => el.setAttribute('data-pass', ''));
  await drag();
  expect(await page.locator('section').getAttribute('data-y')).toBe('30');
  expect(await page.locator('button').getAttribute('data-x')).toBe('60');
  expect(await page.title()).toBe('xx');
});

test('замена из обработчика abort получает ручку и исходный CSS', async ({ page }) => {
  await page.setContent('<button style="touch-action:manipulation">Card</button>');
  const state = await page.evaluate(async () => {
    const { bindPointer } = await import('/dist/motion/index.js');
    const { createDrag } = await import('/dist/gestures/index.js');
    const button = document.querySelector('button')!;
    button.setPointerCapture = () => {};
    const initial = bindPointer(button, createDrag({ axis: 'x' }));
    let last!: ReturnType<typeof bindPointer>;
    const a = createDrag({ axis: 'x', inertia: false });
    const b = createDrag({ axis: 'y', inertia: false });
    initial.signal.addEventListener('abort', () => { last = bindPointer(button, b); });
    const interrupted = bindPointer(button, a);
    for (const [i, type] of ['pointerdown', 'pointerup'].entries()) {
      button.dispatchEvent(new PointerEvent(type, { isPrimary: true, clientX: 40 * i, clientY: 20 * i, buttons: 1 - i }));
    }
    const before = [a.x, b.y, button.style.touchAction, interrupted.signal.aborted];
    last.dispose();
    return { before, after: button.style.touchAction };
  });
  expect(state).toEqual({ before: [0, 20, 'pan-x pinch-zoom', true], after: 'manipulation' });
});
