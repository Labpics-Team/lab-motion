import { expect, test } from './fixtures/harness';

test('parallax moves hit targets in depth order with one synchronous write', async ({ page }) => {
  const scene = await page.evaluateHandle(async () => {
    const { createParallax } = await import('/dist/behaviors/index.js');
    const { MotionValue } = await import('/dist/driver/index.js');
    const plane = document.body.appendChild(document.createElement('div'));
    const sheet = document.head.appendChild(document.createElement('style'));
    sheet.textContent = '.plane { transform-origin: 50% 50% 1px !important }';
    plane.className = 'plane';
    plane.style.cssText = 'position:relative;width:400px;height:300px;transform-style:flat!important;transform-origin:20% 30% 3px';
    const clicks: string[] = [];
    function layer(id: string, x: number, y: number) {
      const button = plane.appendChild(document.createElement('button'));
      button.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:32px;height:32px;transform:none!important`;
      button.onclick = () => clicks.push(id);
      return button;
    }
    const near = layer('near', 80, 80), far = layer('far', 120, 100);
    const styles = () => [plane, near, far].map(node => node.style.cssText);
    const original = styles();
    const effect = createParallax(plane, new Map([[near, 1], [far, 0.5]]));
    const value = new MotionValue({ initial: 0, spring: { mass: 1, stiffness: 170, damping: 26 } });
    const off = value.onChange(effect.move);
    const observer = new MutationObserver(() => {});
    observer.observe(plane, { attributes: true, subtree: true });
    effect.move(80, 40);
    const writes = observer.takeRecords().map(record => record.target === plane);
    observer.disconnect();
    const positions = () => [near, far].map(node => {
      const { x, y } = node.getBoundingClientRect();
      return [x, y];
    });
    return { clicks, writes, positions, value, cleanup() {
      effect.dispose();
      value.snapTo(10);
      off();
      value.destroy();
      effect.dispose();
      sheet.remove();
      return { original, restored: styles(), effects: document.getAnimations().length };
    } };
  });
  expect(await scene.evaluate(s => s.writes)).toEqual([true]);
  expect(await scene.evaluate(s => s.positions())).toEqual([[160, 120], [160, 120]]);
  await page.mouse.click(176, 136);
  expect(await scene.evaluate(s => { s.value.snapTo(-40); return s.positions(); })).toEqual([[40, 80], [100, 100]]);
  await page.mouse.click(116, 116);
  expect(await scene.evaluate(s => s.clicks)).toEqual(['near', 'far']);
  const { original, restored, effects } = await scene.evaluate(s => s.cleanup());
  expect(restored).toEqual(original);
  expect(effects).toBe(0);
});

test('parallax rejects invalid input without partial writes', async ({ page }) => {
  const rejected = await page.evaluate(async () => {
    const { createParallax } = await import('/dist/behaviors/index.js');
    const plane = document.body.appendChild(document.createElement('div'));
    const child = plane.appendChild(document.createElement('div'));
    const other = child.appendChild(document.createElement('div'));
    const observer = new MutationObserver(() => {});
    observer.observe(plane, { attributes: true, subtree: true });
    function rejects(fn: () => void) {
      observer.takeRecords();
      try { fn(); } catch (error) {
        return (error instanceof RangeError || error instanceof TypeError) && !observer.takeRecords().length;
      }
      return false;
    }
    const results = [rejects(() => createParallax(plane, [[child, 1], [other, 2]])),
      rejects(() => createParallax(plane, [[child, 1], [child, 2]])),
      rejects(() => createParallax(plane, [[child, NaN]]))];
    plane.style.overflow = 'hidden';
    results.push(rejects(() => createParallax(plane, [[child, 1]])));
    plane.style.overflow = '';
    const effect = createParallax(plane, [[child, 1]]);
    results.push(rejects(() => effect.move(4, Infinity)));
    effect.dispose();
    observer.disconnect();
    return results;
  });
  expect(rejected).toEqual([true, true, true, true, true]);
});
