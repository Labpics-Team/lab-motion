// node bench/spring-flight.mjs [entry] — фактическая геометрия и конец движения, не замер цены кадра.
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';

const entry = process.argv[2] ?? '@labpics/motion';
const code = (await build({ stdin: { contents: `export { animate } from '${entry}'`, resolveDir: process.cwd() },
  bundle: true, write: false, minify: true, target: 'es2022', format: 'iife', globalName: 'lib', tsconfigRaw: {} })).outputFiles[0].text;

async function trial({ count, stream, changing }) {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const els = Array.from({ length: count }, (_, i) => {
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = `position:absolute;left:300px;top:${300 + i * 40}px;width:8px;height:8px;background:navy`;
    return el;
  });
  // Запас после последней строки: при прокрутке нам не нужен меняющийся
  // вместе с её transform предел scrollTop.
  document.body.style.height = `${700 + count * 40}px`;
  await frame(); await frame();
  const reference = els.map(() => [0, 0, 0, 0]);
  let response, bounce, last = document.timeline.currentTime, targets;
  function advance(ms) {
    // RK4 с шагом ≤0.1 мс. Ускорение из уравнения, без формул/семплера пакета.
    const w = 2000 * Math.PI / response, k = w * w, c = 2 * (1 - bounce) * w;
    const n = Math.ceil(ms * 10), dt = ms / 1000 / n;
    reference.forEach((s, i) => {
      for (let axis = 0; axis < 2; axis++) {
        const goal = targets[i][axis];
        let x = s[axis], v = s[axis + 2];
        const f = (x, v) => k * (goal - x) - c * v;
        for (let j = 0; j < n; j++) {
          const a = f(x, v), u = v + dt / 2 * a, b = f(x + dt / 2 * v, u);
          const h = v + dt / 2 * b, d = f(x + dt / 2 * u, h);
          const q = v + dt * d, e = f(x + dt * h, q);
          x += dt / 6 * (v + 2 * u + 2 * h + q); v += dt / 6 * (a + 2 * b + 2 * d + e);
        }
        s[axis] = x; s[axis + 2] = v;
      }
    });
  }
  let writes = 0, calls = 0;
  const observer = new MutationObserver(records => { writes += records.length; });
  observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['style'] });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = cb => { calls++; return raf(cb); };
  const history = [], changes = stream ? 80 : 4;
  let worst = 0, first, frameIndex = 0, remaining = 0;
  for (let j = 0; j <= changes; j++) {
    if (j === changes / 2 && count > 1) scrollTo(0, count * 40);
    response = changing ? [320, 540, 280, 460][j % 4] : 320;
    bounce = changing ? [0, .25, .1, .4][j % 4] : 0;
    targets = els.map((_, i) => j === changes ? [0, 0] : [Math.round(190 * Math.cos(j * .84 + i / count)), Math.round(70 * Math.sin(j * 1.3 + i))]);
    for (let i = 0; i < count; i++) {
      const [x, y] = targets[i];
      const run = lib.animate(els[i], { x, y }, { spring: { response, bounce } });
      remaining++;
      history.push(run.finished.then(({ status }) => { remaining--; return status; }));
    }
    const frames = stream ? 1 : [4, 5, 4, 7][j % 4];
    const issued = last;
    for (let f = 0; j === changes ? remaining > 0 : f < frames; f++) {
      if (document.timeline.currentTime - issued > 3000) throw Error(`unfinished: ${remaining}`);
      await new Promise(resolve => raf(resolve));
      const now = document.timeline.currentTime;
      advance(now - last); last = now; frameIndex++;
      els.forEach((el, i) => {
        const box = el.getBoundingClientRect(), x = box.left - 300, y = box.top + scrollY - 300 - i * 40;
        const error = Math.hypot(x - reference[i][0], y - reference[i][1]);
        if (!first && error > 2) first = { frameIndex, i, x, y, expected: reference[i].slice(0, 2) };
        worst = Math.max(worst, error);
      });
    }
  }
  const outcomes = await Promise.all(history);
  const pending = calls, end = writes;
  for (let i = 0; i < 4; i++) await new Promise(resolve => raf(resolve));
  observer.disconnect();
  const missed = els.filter((el, i) => {
    const box = el.getBoundingClientRect();
    return Math.abs(box.left - 300) > .01 || Math.abs(box.top + scrollY - 300 - i * 40) > .01;
  });
  return { worst: +worst.toFixed(3), first, missed: missed.length, effects: document.getAnimations().length,
    writes: writes - end, requests: calls - pending,
    statuses: outcomes.filter((s, i) => s !== (i < outcomes.length - count ? 'stopped' : 'finished')).length };
}

for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    for (const spec of [{ count: 1, stream: false, changing: false }, { count: 1, stream: true, changing: true },
      { count: 96, stream: false, changing: true }]) {
      await page.goto('data:text/html,<!doctype html><body style="margin:0">');
      await page.addScriptTag({ content: code });
      const result = await page.evaluate(trial, spec);
      console.log(engine.name(), spec, result);
      if (!(result.worst <= 2) || result.statuses || result.missed || result.effects || result.writes || result.requests) process.exitCode = 1;
    }
  } finally { await browser.close(); }
}
