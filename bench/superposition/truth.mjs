// Сумма против независимого интегрирования ОДУ, три браузера, четыре перехвата подряд.
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';
const code = (await build({ entryPoints: ['bench/superposition/engine.ts'], bundle: true, minify: true, write: false,
  format: 'iife', globalName: 'lib', target: 'es2022', tsconfigRaw: {} })).outputFiles[0].text;
async function trial({ response, bounce }) {
  const frame = () => new Promise(r => requestAnimationFrame(r));
  const el = document.body.appendChild(document.createElement('div'));
  el.style.cssText = 'position:absolute;left:300px;top:300px;width:9px;height:9px;background:navy';
  await frame(); await frame();
  const w = 2 * Math.PI / (response / 1000), k = w * w, c = 2 * (1 - bounce) * w;
  const s = { x: 0, y: 0, vx: 0, vy: 0 };
  let goal = [0, 0], last = document.timeline.currentTime, worst = 0, step = 0, prev = 0, finalError;
  const integrate = to => { // RK4, шаг 0.05 мс
    let left = (to - last) / 1000; last = to;
    while (left > 1e-12) {
      const h = Math.min(left, 5e-5); left -= h;
      for (const [p, v, g] of [['x', 'vx', goal[0]], ['y', 'vy', goal[1]]]) {
        const f = (x, u) => -k * (x - g) - c * u, x = s[p], u = s[v];
        const k1 = u, l1 = f(x, u), k2 = u + h / 2 * l1, l2 = f(x + h / 2 * k1, k2), k3 = u + h / 2 * l2, l3 = f(x + h / 2 * k2, k3), k4 = u + h * l3, l4 = f(x + h * k3, k4);
        s[p] = x + h / 6 * (k1 + 2 * k2 + 2 * k3 + k4); s[v] = u + h / 6 * (l1 + 2 * l2 + 2 * l3 + l4);
      }
    }
  };
  const goals = { 0: [200, 40], 4: [-60, 90], 9: [150, -80], 13: [150, 30], 20: [0, 0] };
  for (let i = 0; i < 90; i++) {
    const now = document.timeline.currentTime;
    integrate(now);
    const box = el.getBoundingClientRect(), e = Math.hypot(box.left - 300 - s.x, box.top - 300 - s.y);
    worst = Math.max(worst, e); step = Math.max(step, Math.abs(box.left - prev)); prev = box.left; finalError = e;
    if (goals[i]) { goal = goals[i]; lib.animate(el, { x: goal[0], y: goal[1] }, { response, bounce }); }
    await frame();
  }
  return { worstPx: +worst.toFixed(3), finalPx: +finalError.toFixed(4), left: el.getAnimations().length };
}
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    for (const spring of [{ response: 320, bounce: 0 }, { response: 400, bounce: 0.4 }]) {
      await page.goto('data:text/html,<!doctype html><body style="margin:0">');
      await page.addScriptTag({ content: code });
      console.log(engine.name(), JSON.stringify(spring), JSON.stringify(await page.evaluate(trial, spring)));
    }
  } finally { await browser.close(); }
}
