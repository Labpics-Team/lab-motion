// node bench/superposition/race.mjs [counts] [rounds] [scenarios]
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { scene, measure, taskTime } from '../race.mjs';
import { canonicalGzip } from '../../scripts/compression-oracle.mjs';
const counts = (process.argv[2] || '100,300').split(',').map(Number), rounds = Number(process.argv[3] || 5);
const scenarios = (process.argv[4] || 'start,start-group,reverse,stream').split(',');
const make = async contents => (await build({ stdin: { contents, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, minify: true,
  write: false, platform: 'browser', format: 'iife', globalName: 'lib', target: 'es2022', tsconfigRaw: {} })).outputFiles[0].text;
const bundles = {
  waapi: 'var lib = {};', 'waapi-reuse': 'var lib = {};',
  lab: await make("export { animate } from '@labpics/motion'"),
  sum: await make("export { animate } from './bench/superposition/engine.ts'"),
};
console.log('gzip', Object.fromEntries(Object.entries(bundles).map(([k, v]) => [k, canonicalGzip(Buffer.from(v)).length])));
const med = (xs, d = 2) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[s.length >> 1].toFixed(d) : '—'; };
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const cdp = await page.context().newCDPSession(page), events = [];
  cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
  async function run(name, scenario, count, mode) {
    await page.goto('data:text/html,<!doctype html><body>');
    await page.addScriptTag({ content: bundles[name] });
    await page.evaluate(async mode => {
      if (mode === 'busy') { const spin = () => requestAnimationFrame(spin); spin(); }
      const el = document.createElement('i'); el.style.display = 'block'; document.documentElement.append(el);
      if (window.lib.animate) window.lib.animate(el, { x: 1 }, { duration: 50, ease: 'linear' });
      await new Promise(r => setTimeout(r, 300)); el.remove();
    }, mode);
    if (mode === 'poses') return measure(scenario, await page.evaluate(scene, { name, scenario, count, mode }));
    events.length = 0;
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', categories: 'toplevel,blink.user_timing' });
    const d = await page.evaluate(scene, { name, scenario, count, mode });
    const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end'); await done;
    return { ...taskTime(events), requests: d.calls.length, errors: d.errors };
  }
  for (const count of counts) for (const scenario of scenarios) {
    const names = Object.keys(bundles).filter(n => n !== 'waapi-reuse' || !scenario.startsWith('start')), rows = [];
    for (let r = 0; r < rounds; r++) for (const mode of ['idle', 'busy', 'poses']) for (let i = 0; i < names.length; i++) {
      const name = names[(i + r) % names.length];
      rows.push({ name, mode, ...await run(name, scenario, count, mode) });
    }
    console.log(`\n${scenario} ×${count}`);
    for (const name of names) {
      const of = mode => rows.filter(r => r.name === name && r.mode === mode);
      const per = mode => med(of(mode).map(r => r.total / r.requests)).padStart(7);
      console.log(name.padEnd(12), 'idle', per('idle'), 'busy', per('busy'), '| longest', med(of('idle').map(r => r.longest)).padStart(6),
        med(of('busy').map(r => r.longest)).padStart(6), '| finish', med(of('poses').map(r => r.finishMs)), 'gap', med(of('poses').map(r => r.maxGap)),
        [...new Set(rows.filter(r => r.name === name).flatMap(r => r.errors))].join());
    }
  }
} finally { await browser.close(); }
