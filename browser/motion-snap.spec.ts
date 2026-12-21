import { expect, test } from './fixtures/harness';

test('a point on a growing cover stays under the pointer, even on a scaled page', async ({ page }) => {
  await page.setContent(`<form style="transform:scale(.8);transform-origin:top left">
    <div style="width:360px;height:520px">
      <button style="width:350px;height:100px;border:0;padding:0;display:block">
        <img alt="Cover" width="240" height="240" style="display:block;transform-origin:top left"
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
      </button>
    </div>
  </form>`);
  const cover = page.locator('img');
  await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const handle = document.querySelector('button')!, cover = document.querySelector('img')!;
    const log: string[] = [];
    document.querySelector('form')!.onsubmit = e => { e.preventDefault(); log.push('submit'); };
    const sheet = snap(handle, [
      [handle.parentElement!, { y: [440, 0] }],
      [cover, { y: [-24, 48], scale: [.25, 1] }],
    ], { onChange: stop => log.push(String(stop)) });
    let grip = 0, error = 0, moves = 0;
    handle.addEventListener('pointerdown', e => {
      const r = cover.getBoundingClientRect();
      grip = (e.clientY - r.top) / r.height;
    });
    handle.addEventListener('pointermove', e => {
      if (!e.buttons) return;
      moves++;
      const r = cover.getBoundingClientRect();
      error = Math.max(error, Math.abs(r.top + grip * r.height - e.clientY));
    });
    Object.assign(window, { result: () => ({ error, moves, log }), sheet });
  });
  const start = (await cover.boundingBox())!;
  const x = start.x + .5 * start.width, y = start.y + .75 * start.height;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 140, { steps: 12 });
  await page.mouse.up();
  const result = await page.evaluate(() =>
    (window as Window & typeof globalThis & { result(): { error: number; moves: number; log: string[] } }).result());
  expect(result.moves).toBeGreaterThan(0);
  expect(result.error).toBeLessThan(.1);
  expect(result.log).toEqual(['1']);
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
  expect((await cover.boundingBox())!.width).toBeCloseTo(192, 1);
});

test('release follows the last deliberate turn, including after an overdrag', async ({ page }) => {
  const traces = await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    return [
      [[0, 0], [200, 40], [75, 75], [75, 77]],
      [[0, 0], [330, 55], [190, 88], [190, 95]],
      [[0, 0], [600, 40], [550, 50], [500, 60]],
    ].map(points => {
      const el = document.body.appendChild(document.createElement('button'));
      el.setPointerCapture = () => {};
      const sheet = snap(el, [[el, { y: [0, 500] }]]);
      const events: number[] = [];
      const top = el.getBoundingClientRect().top;
      for (const [i, [y, timeStamp]] of points.entries()) {
        const type = i === 0 ? 'pointerdown' : i === points.length - 1 ? 'pointerup' : 'pointermove';
        const event = new PointerEvent(type, { clientY: y, isPrimary: true, pointerId: 1, buttons: type === 'pointerup' ? 0 : 1 });
        Object.defineProperty(event, 'timeStamp', { value: timeStamp });
        el.dispatchEvent(event);
        events.push(el.getBoundingClientRect().top - top);
      }
      const animation = el.getAnimations()[0];
      const samples = [10, 20, 30, 600].map(ms => {
        if (animation) animation.currentTime = ms;
        return el.getBoundingClientRect().top - top;
      });
      sheet.dispose();
      el.remove();
      return { samples, events };
    });
  });
  expect(traces[2]!.events[2]).toBeCloseTo(450, 1);
  for (const { samples, events } of traces) {
    expect(samples[0]).toBeLessThan(events.at(-1)!);
    expect(samples.at(-1)).toBeCloseTo(0, 1);
    expect(samples).toEqual([...samples].sort((a, b) => b - a));
  }
});

test('catching a horizontal throw freezes the visible pose through the next frame', async ({ page }) => {
  const state = await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const button = document.body.appendChild(document.createElement('button'));
    button.style.cssText = 'touch-action:none;translate:7px;opacity:.7';
    button.setPointerCapture = () => {};
    const sheet = snap(button, [[button, { x: [0, 300], opacity: [.4, 1] }]], {});
    const read = () => button.getBoundingClientRect().left;
    const start = read();
    sheet.to(1);
    const animation = button.getAnimations()[0]!;
    animation.currentTime = 87;
    const before = read();
    const pointer = (kind: string, dx: number) => button.dispatchEvent(new PointerEvent(kind, {
      clientX: before + dx, pointerId: 3, isPrimary: true, buttons: kind === 'pointercancel' ? 0 : 1,
    }));
    pointer('pointerdown', 0);
    const pressed = read();
    await new Promise(requestAnimationFrame);
    const held = read();
    pointer('pointermove', -31);
    const moved = read();
    pointer('pointercancel', -31);
    const released = read();
    for (const a of button.getAnimations()) a.finish();
    await new Promise(requestAnimationFrame);
    const end = read();
    sheet.dispose();
    sheet.dispose();
    sheet.to(0);
    button.click();
    return { start, before, pressed, held, moved, released, end,
      style: [button.style.touchAction, button.style.translate, button.style.opacity],
      live: button.getAnimations().length };
  });
  expect(state.before - state.start).toBeGreaterThan(30);
  expect(state.before - state.start).toBeLessThan(270);
  expect(state.pressed).toBeCloseTo(state.before, 1);
  expect(state.held).toBeCloseTo(state.before, 1);
  expect(state.moved).toBeCloseTo(state.before - 31, 1);
  expect(state.released).toBeCloseTo(state.moved, 1);
  expect(state.end).toBeCloseTo(state.start + 300, 1);
  expect(state.style).toEqual(['none', '7px', '0.7']);
  expect(state.live).toBe(0);
});

test('keyboard, tap and a sideways miss with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setContent('<button type="button" style="width:90px;height:40px">More</button>');
  await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const button = document.querySelector('button')!;
    snap(button, [[button, { y: [0, 300] }]], {
      onChange: stop => button.textContent += String(stop),
    });
  });
  const button = page.locator('button');
  await page.mouse.move(20, 20);
  await page.mouse.down();
  await page.mouse.move(370, 20);
  await page.mouse.up();
  await expect(button).toHaveText('More');
  await button.press('Enter');
  await button.press('Space');
  await button.click();
  await expect(button).toHaveText('More101');
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test('the grabbed point follows a moving child of a scaling parent, with no second CSS transition', async ({ page }) => {
  await page.setContent(`<div style="transform-origin:top left;transition:all 2s">
    <button style="height:100px;display:block;transition:all 2s">Open</button>
  </div>`);
  const result = await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const button = document.querySelector('button')!;
    const panel = button.parentElement!;
    const center = () => {
      const rect = button.getBoundingClientRect();
      return rect.top + rect.height / 2;
    };
    const original = center();
    button.setPointerCapture = () => {};
    const sheet = snap(button, [[panel, { scale: [.6, 1] }], [button, { y: [0, 300] }]]);
    const start = center();
    const send = (type: string, delta: number) => button.dispatchEvent(new PointerEvent(type, {
      clientY: start + delta, isPrimary: true, buttons: type === 'pointerup' ? 0 : 1,
    }));
    send('pointerdown', 0);
    const errors = [39, 78, 156, 234, 280].map(delta => {
      send('pointermove', delta);
      return center() - start - delta;
    });
    send('pointerup', 280);
    for (const effect of document.getAnimations()) effect.finish();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const end = center();
    sheet.dispose();
    return { start, errors, original, end, reset: center(), live: document.getAnimations().length };
  });
  expect(result.start).toBeCloseTo(result.original - 20, 1);
  expect(Math.max(...result.errors.map(Math.abs))).toBeLessThan(.1);
  expect(result.end).toBeCloseTo(result.original + 300, 1);
  expect(result.reset).toBeCloseTo(result.original, 1);
  expect(result.live).toBe(0);
});

test('remounting the same handle transfers the gesture and restores the original CSS once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setContent('<button style="translate:7px!important;touch-action:pan-y!important">Toggle</button>');
  const state = await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const el = document.querySelector('button')!;
    const original = el.style.cssText;
    const before = snap(el, [[el, { x: [0, 40] }]]);
    before.to(1);
    let rejected = false;
    try { snap(el, [[el, { x: [0, NaN] }]]); } catch { rejected = true; }
    let missing = false;
    try { snap(el, [[document.querySelector('.missing')!, { x: [0, 100] }]]); } catch { missing = true; }
    const retained = getComputedStyle(el).translate;
    const next = snap(el, [[el, { x: [0, 100] }]]);
    el.click();
    before.dispose();
    before.to(0);
    const current = getComputedStyle(el).translate;
    next.dispose();
    el.click();
    return { retained, current, rejected, missing, restored: el.style.cssText === original };
  });
  expect(state).toEqual({ retained: '40px', current: '100px', rejected: true, missing: true, restored: true });
});

test('cancelling the leading effect settles every layer and leaves the next gesture usable', async ({ page }) => {
  await page.setContent('<button>Toggle</button><div></div>');
  const state = await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const el = document.querySelector('button')!, cover = document.querySelector('div')!;
    const sheet = snap(el, [[el, { x: [0, 40] }], [cover, { scale: [.5, 1] }]]);
    sheet.to(1);
    el.getAnimations()[0]!.cancel();
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    const end = [document.getAnimations().length, getComputedStyle(el).translate, cover.style.scale];
    sheet.to(0);
    const running = document.getAnimations().length;
    sheet.dispose();
    return { end, running };
  });
  expect(state).toEqual({ end: [0, '40px', '1'], running: 2 });
});

test('a missed pointerup outside the window cannot lock the next drag', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setContent('<button style="width:160px;height:40px">Drag</button>');
  const positions = await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const el = document.querySelector('button')!;
    el.setPointerCapture = () => {};
    const sheet = snap(el, [[el, { y: [0, 400] }]]);
    const top = el.getBoundingClientRect().top;
    const pose = () => [Math.round(el.getBoundingClientRect().top - top), el.getAnimations().length];
    let pointerType = 'mouse', pointerId = 1;
    const send = (type: string, dy: number, buttons = 1) => el.dispatchEvent(new PointerEvent(type, {
      pointerType, isPrimary: true, clientY: top + dy, pointerId, buttons,
    }));
    send('pointerdown', 5);
    send('pointermove', 288);
    send('pointermove', -86, 0);
    send('pointermove', 20, 0);
    const hover = pose();
    send('pointerdown', 410);
    send('pointermove', 195);
    window.dispatchEvent(new Event('blur'));
    const blur = pose();
    send('pointerdown', 410);
    send('pointermove', 280);
    // В другом окне отпускание и возвращение мыши могут пройти без единого события.
    el.hasPointerCapture = () => true;
    el.releasePointerCapture = () => {};
    pointerId++;
    send('pointerdown', 280);
    send('pointermove', 15);
    send('pointerup', 15, 0);
    const next = pose();
    pointerType = 'pen';
    send('pointerdown', 5);
    send('pointermove', 288);
    send('pointermove', 25, 0);
    const pen = pose();
    sheet.dispose();
    return { hover, blur, next, pen };
  });
  expect(positions).toEqual({ hover: [400, 0], blur: [400, 0], next: [0, 0], pen: [400, 0] });
});

test('multiple changing scales keep the grabbed point under the finger without reading layout on move', async ({ page }) => {
  const traces = await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    return [2, 3, 7].map(depth => {
      const layers: [HTMLElement, { scale: [number, number] }][] = [];
      let root = document.body;
      for (let i = 0; i < depth; i++) {
        root = root.appendChild(document.createElement('div'));
        root.style.transformOrigin = 'top left';
        layers.push([root, { scale: [.5, 1] }]);
      }
      const el = root.appendChild(document.createElement('button'));
      el.style.cssText = 'height:100px;display:block';
      el.setPointerCapture = () => {};
      const sheet = snap(el, [...layers, [el, { y: [0, 300] }]]);
      const rect = el.getBoundingClientRect.bind(el);
      const center = () => rect().top + rect().height / 2;
      const start = center();
      const send = (type: string, delta: number) => el.dispatchEvent(new PointerEvent(type, {
        pointerId: 7, isPrimary: true, clientY: start + delta, buttons: 1,
      }));
      send('pointerdown', 0);
      let reads = 0, error = 0;
      el.getBoundingClientRect = () => { reads++; return rect(); };
      for (const delta of [15, 75, 120, 173, 260, 210, 45]) {
        send('pointermove', delta);
        error = Math.max(error, Math.abs(center() - start - delta));
      }
      sheet.dispose();
      layers[0]![0].remove();
      return { reads, error };
    });
  });
  for (const trace of traces) {
    expect(trace.reads).toBe(0);
    expect(trace.error).toBeLessThan(.1);
  }
});

test('a nested button keeps its keyboard and click after dragging the parent', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setContent('<section style="width:330px;height:300px"><button>Card</button></section>');
  await page.evaluate(async () => {
    const { snap } = await import('/dist/motion/index.js');
    const card = document.querySelector('button')!, panel = document.querySelector('section')!;
    snap(panel, [[panel, { y: [0, 100] }]], { onChange: () => { panel.dataset.moved = 'yes'; } });
    snap(card, [[card, { x: [0, 130] }]], { onChange: stop => { card.dataset.stop = String(stop); } });
    card.addEventListener('click', () => { card.textContent += '.'; });
  });
  const button = page.locator('button');
  await button.press('Enter');
  await expect(button).toHaveAttribute('data-stop', '1');
  await button.press('Space');
  await expect(button).toHaveAttribute('data-stop', '0');
  expect(await page.locator('section').getAttribute('data-moved')).toBeNull();
  await page.mouse.move(299, 88);
  await page.mouse.down();
  await page.mouse.move(299, 198);
  await page.mouse.up();
  await expect(page.locator('section')).toHaveAttribute('data-moved', 'yes');
  await button.click();
  await expect(button).toHaveText('Card...');
  await expect(button).toHaveAttribute('data-stop', '1');
});
