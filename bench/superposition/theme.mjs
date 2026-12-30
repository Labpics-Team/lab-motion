// Цвет обязан быть посередине на середине пути, а тема может смениться в полёте и после конца.
// node bench/superposition/theme.mjs
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';
const code = (await build({ entryPoints: ['bench/superposition/engine.ts'], bundle: true, minify: true, write: false,
  format: 'iife', globalName: 'lib', target: 'es2022', tsconfigRaw: {} })).outputFiles[0].text;
async function trial() {
  const out = [], root = document.documentElement, bad = [];
  const make = () => { const el = document.body.appendChild(document.createElement('div')); el.style.cssText = 'width:20px;height:20px;background-color:rgb(255,255,255);box-shadow:0px 0px 0px rgba(0,0,0,0.5)'; return el; };
  const rgb = el => getComputedStyle(el).backgroundColor.match(/[\d.]+/g).slice(0, 3).map(Number);
  const near = (name, got, want) => { const ok = want.every((v, i) => Math.abs(got[i] - v) <= 2); out.push(`${ok ? 'ok ' : 'BAD'} ${name}: ${got}${ok ? '' : ` вместо ${want}`}`); if (!ok) bad.push(name); };
  await new Promise(r => setTimeout(r, 50));
  for (const value of ['rgb(0 103 244 / 1)', '#0067f4', 'rgb(0, 103, 244)']) {
    const el = make(), a = lib.animate(el, { backgroundColor: value }, { duration: 1000, ease: 'linear' });
    a.pause(); a.seek(500); near('середина ' + value, rgb(el), [127.5, 179, 249.5]); a.stop();
  }
  { const el = make(), a = lib.animate(el, { boxShadow: '0px 8px 20px rgba(0,0,0,0.5)' }, { duration: 1000, ease: 'linear' });
    a.pause(); a.seek(500);
    near('середина тени', getComputedStyle(el).boxShadow.replace(/rgba?\([^)]*\)/, '').match(/[\d.]+/g).map(Number), [0, 4, 10]); a.stop(); }
  root.style.setProperty('--fill', 'rgb(0 103 244 / 1)');
  const el = make(), a = lib.animate(el, { backgroundColor: 'var(--fill)' }, { duration: 1000, ease: 'linear' });
  a.pause(); a.seek(500); near('var, середина', rgb(el), [127.5, 179, 249.5]);
  root.style.setProperty('--fill', 'rgb(10 110 240 / 1)'); near('уточнение в полёте', rgb(el), [132.5, 182.5, 247.5]);
  a.finish(); await a.finished; near('конец', rgb(el), [10, 110, 240]);
  root.style.setProperty('--fill', 'rgb(255 208 0 / 1)'); near('тема после конца', rgb(el), [255, 208, 0]);
  return { out, bad: bad.length };
}
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    await page.goto('data:text/html,<!doctype html><body>');
    await page.addScriptTag({ content: code });
    const { out, bad } = await page.evaluate(trial);
    console.log(engine.name(), bad ? `ПЛОХО: ${bad}` : 'всё верно', '\n  ' + out.join('\n  '));
    if (bad) process.exitCode = 1;
  } finally { await browser.close(); }
}
