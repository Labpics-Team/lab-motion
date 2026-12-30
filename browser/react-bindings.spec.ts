import { build } from 'esbuild';
import { expect, test } from './fixtures/harness';

// Bundle as a consumer: React is an optional peer, not an import-map entry on the harness page.
test('React projects a commit without frame renders and releases a captured pointer on detach', async ({ page }) => {
  const app = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { createElement as h, useState, StrictMode } from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { bindPointer } from '@labpics/motion';
      import { createDomProjection } from '@labpics/motion/projection';
      import { useProjection, useMotionRef } from '@labpics/motion/react';
      const frames = [];
      const projector = createDomProjection({ requestFrame: cb => frames.push(cb), radius: false });
      let renders = 0;
      const bind = el => bindPointer(el, {
        pointerDown() {},
        pointerMove() {}, pointerUp() {},
        pointerCancel() { document.body.dataset.cancelled = 'true'; },
      });
      function App() {
        renders++;
        const [shift, move] = useState(false);
        const [shown, show] = useState(true);
        const capture = useProjection(projector);
        const ref = useMotionRef(bind);
        window.detach = () => flushSync(() => show(false));
        window.advance = () => {
          const before = renders;
          for (let i = 0; i < 6; i++) frames.shift()();
          return renders - before;
        };
        return shown && h('button', { ref, style: {marginLeft: shift ? 120 : 0},
          onClick: e => { capture([e.currentTarget]); move(true); } }, 'Move');
      }
      createRoot(document.body.appendChild(document.createElement('div'))).render(h(StrictMode, null, h(App)));
    ` },
    bundle: true, write: false, define: { 'process.env.NODE_ENV': '"development"' },
  });
  await page.addScriptTag({ content: app.outputFiles[0]!.text });
  const button = page.getByRole('button', { name: 'Move' });
  await button.click();
  await expect(button).toHaveCSS('margin-left', '120px');
  const before = await button.evaluate(el => el.getBoundingClientRect().left);
  expect(await page.evaluate('window.advance()')).toBe(0);
  const box = (await button.boundingBox())!;
  expect(box.x).toBeGreaterThan(before);
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.evaluate('window.detach()');
  await expect(page.locator('body')).toHaveAttribute('data-cancelled', 'true');
  await page.mouse.up();
});
