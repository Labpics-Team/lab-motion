import type { Playback } from '../src/motion/index.js';
import { expect, test } from './fixtures/harness';
import { verifyJourneyTuple } from './fixtures/journey-tuple';

test('Root value carries panel motion across replacement and ignores late clicks after disposal', async ({ page }, info) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const [bundle, panel] = await Promise.all([
    page.waitForResponse('/browser/.artifacts/motion-root.js'),
    page.evaluateHandle(async () => {
      const { scope } = await import('/browser/.artifacts/motion-root.js');
      const root = document.body.appendChild(document.createElement('main'));
      const area = scope(root);
      const width = area.value(80);
      const buttons: HTMLButtonElement[] = [];
      const runs: Playback[] = [];
      let clicks = 0, writes = 0;

      // The value belongs to the whole interaction; each button owns only its listener.
      function mount(open: boolean): HTMLElement {
        const button = document.createElement('button');
        button.textContent = open ? 'Close' : 'Open';
        buttons.push(button);
        const node = open ? document.createElement('section') : button;
        if (open) node.append(button);
        node.style.width = `${width.get()}px`;
        root.replaceChildren(node);
        const view = area.scope(node);
        view.on(button, 'click', () => {
          clicks++;
          view.dispose();
          surface = mount(!open);
          runs.push(width.animate(open ? 80 : 420, { spring: { mass: 1, stiffness: 170, damping: 26 } }));
        });
        return node;
      }

      let surface = mount(false);
      width.subscribe(value => {
        surface.style.width = `${value}px`;
        writes++;
      });
      return {
        area, buttons, runs,
        current: () => runs[runs.length - 1],
        snapshot: () => ({ width: surface.getBoundingClientRect().width, clicks, writes }),
      };
    }),
  ]);
  await verifyJourneyTuple(page, info, bundle);
  const snapshot = () => panel.evaluate(state => state.snapshot());
  const settle = async () => {
    const duration = await panel.evaluate(state => state.current().duration);
    await page.clock.runFor(Math.ceil(duration) + 32);
    expect(await panel.evaluate(state => state.current().finished)).toEqual({ status: 'finished' });
  };

  const button = page.getByRole('button');
  await button.press('Enter');
  await page.clock.runFor(64);
  const opening = await snapshot();
  expect(opening.width).toBeGreaterThan(80);
  expect(opening.width).toBeLessThan(420);
  await button.press('Enter');
  await panel.evaluate(({ buttons }) => buttons[1].click());
  const boundary = await snapshot();
  expect(boundary.clicks).toBe(2);
  expect(boundary.width).toBe(opening.width);
  // The first frame still carries outward velocity despite the new, smaller target.
  await page.clock.runFor(16);
  expect((await snapshot()).width).toBeGreaterThan(boundary.width);
  expect(await panel.evaluate(({ runs }) => runs[0].finished)).toEqual({ status: 'stopped' });
  await settle();
  expect((await snapshot()).width).toBe(80);

  await button.click();
  await settle();
  expect(await snapshot()).toMatchObject({ width: 420, clicks: 3 });
  await button.press('Enter');
  await page.clock.runFor(32);
  const closing = await snapshot();
  expect(closing.width).toBeLessThan(420);
  expect(closing.width).toBeGreaterThan(80);
  await panel.evaluate(({ area, buttons }) => {
    area.dispose();
    buttons.forEach(button => button.click());
  });
  await page.clock.runFor(64);
  expect(await snapshot()).toEqual(closing);
  expect(await panel.evaluate(state => state.current().finished)).toEqual({ status: 'stopped' });
});
