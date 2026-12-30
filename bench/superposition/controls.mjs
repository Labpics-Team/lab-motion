// Цвета, темы и управление. node bench/superposition/controls.mjs
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';
const code = (await build({ entryPoints: ['bench/superposition/engine.ts'], bundle: true, minify: true, write: false,
  format: 'iife', globalName: 'lib', target: 'es2022', tsconfigRaw: {} })).outputFiles[0].text;
async function trial() {
  const wait = ms => new Promise(r => setTimeout(r, ms)), out = {};
  const make = () => { const el = document.body.appendChild(document.createElement('div')); el.style.cssText = 'position:absolute;left:100px;top:100px;width:20px;height:20px;background-color:#fff'; return el; };
  const bg = el => getComputedStyle(el).backgroundColor, x = el => +(el.getBoundingClientRect().left - 100).toFixed(1);
  const root = document.documentElement;
  await wait(50);
  for (const value of ['rgb(0 103 244 / 1)', 'rgb(0 114 238)', 'oklch(0.6 0.2 250)', '#123456']) {
    const el = make(), a = lib.animate(el, { backgroundColor: value }, { duration: 100, ease: 'linear' });
    out['color ' + value] = [(await a.finished).status, bg(el)].join(' ');
  }
  { root.style.setProperty('--alias', '#0067f4');
    const el = make(), a = lib.animate(el, { backgroundColor: 'var(--alias)' }, { duration: 1500, ease: 'linear' });
    a.pause(); a.seek(750); const mid = bg(el);
    root.style.setProperty('--alias', '#ffd000'); const changed = bg(el);
    a.finish(); await a.finished; const end = bg(el);
    root.style.setProperty('--alias', '#00ff00');
    out.theme = { mid, changed, end, later: bg(el), inline: el.style.backgroundColor }; }
  { const el = make(), a = lib.animate(el, { boxShadow: '0px 8px 20px rgb(0 0 0 / 0.5)', filter: 'blur(4px)', width: 80 }, { duration: 200, ease: 'linear' });
    a.pause(); a.seek(100); const c = getComputedStyle(el);
    out.css = [c.width, c.filter, c.boxShadow]; a.stop(); out.stopped = [(await a.finished).status, getComputedStyle(el).width, el.getAnimations().length]; }
  { const el = make(), a = lib.animate(el, { x: 200 }, { duration: 400, ease: 'linear' });
    a.pause(); a.seek(100); const p = x(el); a.seek(300); const q = x(el);
    const b = lib.animate(el, { x: 0 }, { duration: 400, ease: 'linear' }); const joined = x(el);
    await b.finished; out.seek = { p, q, joined, first: (await a.finished).status, end: x(el), left: el.getAnimations().length }; }
  { const el = make(), a = lib.animate(el, { x: 200 }, { duration: 300, ease: 'ease-in-out' });
    await wait(150); a.reverse(); await a.finished; out.reverse = x(el); }
  { const els = [make(), make(), make()], a = lib.animate(els, { x: 90 }, { duration: 300, ease: 'linear', stagger: 100, delay: 50 });
    a.pause(); a.seek(200); out.stagger = els.map(x); a.finish(); await a.finished; out.staggerEnd = els.map(x); }
  { const el = make(); let a; for (let i = 1; i <= 5; i++) { a = lib.animate(el, { x: i * 40 }, { response: 300, bounce: 0.3 }); await wait(30); }
    out.burst = [(await a.finished).status, x(el), el.style.translate, el.getAnimations().length]; }
  return out;
}
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    page.on('pageerror', e => console.log('PAGE ERROR', e.message));
    await page.goto('data:text/html,<!doctype html><body style="margin:0">');
    await page.addScriptTag({ content: code });
    console.log(engine.name(), JSON.stringify(await page.evaluate(trial), null, 1));
  } catch (e) { console.log(engine.name(), String(e).slice(0, 400)); } finally { await browser.close(); }
}
