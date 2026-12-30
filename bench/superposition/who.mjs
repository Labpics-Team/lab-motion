// Кто ведёт карточки на занятой странице: браузер или мы. node bench/superposition/who.mjs
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
const code = (await build({ entryPoints: ['bench/superposition/engine.ts'], bundle: true, minify: true, write: false,
  format: 'iife', globalName: 'lib', target: 'es2022', tsconfigRaw: {} })).outputFiles[0].text;
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const busy of [false, true]) for (const count of [20, 300]) {
    await page.goto('data:text/html,<!doctype html><body>');
    await page.addScriptTag({ content: code });
    console.log({ busy, count }, 'эффектов браузера по ходу:', await page.evaluate(async ({ busy, count }) => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      if (busy) { const spin = () => requestAnimationFrame(spin); spin(); }
      const nodes = Array.from({ length: count }, () => { const el = document.body.appendChild(document.createElement('div')); el.style.cssText = 'width:8px;height:8px'; return el; });
      lib.animate(nodes[0], { opacity: 0.5 }, { duration: 50, ease: 'linear' });
      await wait(300);
      nodes.forEach((el, i) => lib.animate(el, { x: 100 + i }, { duration: 400, ease: 'linear' }));
      const out = [];
      for (const ms of [5, 60, 100, 150, 200]) { await wait(ms); out.push(document.getAnimations().length); }
      return out.join(' ');
    }, { busy, count }));
  }
} finally { await browser.close(); }
