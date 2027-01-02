/** pnpm bench:race [counts] [rounds] [scenarios] — см. bench/race.md. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { makeRoundRobinOrders } from '../bench/order.mjs';
import { sha256Bytes } from '../bench/provenance.mjs';
import { scene, measure, taskTime } from '../bench/race.mjs';
import { springScene } from '../bench/spring-race.mjs';

const root = resolve(import.meta.dirname, '..');
const rivals = resolve(process.env.RIVALS ?? resolve(root, 'node_modules/.race'));
const baseline = resolve(process.env.BASELINE ?? resolve(rivals, 'node_modules/@labpics/motion'));
const counts = (process.argv[2] ?? '1,20,100,500').split(',').map(Number);
const rounds = Number(process.argv[3] ?? 5);
const linear = ['start', 'start-group', 'reverse', 'reverse-group', 'stream'];
const all = [...linear, 'spring-start', 'spring-reverse', 'spring-turn'];
const scenarios = process.argv[4]?.split(',') ?? linear;
if (![...counts, rounds].every(n => Number.isSafeInteger(n) && n > 0) || counts.some(n => n > 1000) ||
    !scenarios.every(s => all.includes(s))) throw new Error(`pnpm bench:race [1,20,100,500] [5] [${all}]`);
const withLinear = scenarios.some(s => linear.includes(s));
const versions = { lab: JSON.parse(readFileSync(resolve(root, 'package.json'))).version };
const bundles = { waapi: 'var lib = {};' };
if (withLinear) {
  Object.assign(versions, { npm060: '0.6.0', motion: '15.0.3', gsap: '3.15.1', animejs: '5.1.0' });
  bundles['waapi-reuse'] = bundles.waapi;
  bundles['waapi-retime'] = bundles.waapi;
}
for (const [name, version] of Object.entries(versions)) {
  const dir = name === 'lab' ? root : name === 'npm060' ? baseline : resolve(rivals, 'node_modules', name);
  const path = resolve(dir, 'package.json');
  const pkg = name === 'lab' || name === 'npm060' ? '@labpics/motion' : name;
  const manifest = existsSync(path) && JSON.parse(readFileSync(path));
  if (manifest.name !== pkg || manifest.version !== version) {
    throw new Error(`Нужен ${pkg}@${version} в ${dir}. Установка: bench/race.md`);
  }
  const contents = `export { ${name === 'gsap' ? 'gsap' : 'animate'} } from '${pkg}'`;
  const result = await build({
    stdin: { contents, resolveDir: name === 'lab' || name === 'npm060' ? dir : rivals },
    bundle: true, minify: true, write: false, platform: 'browser', target: 'es2022',
    format: 'iife', globalName: 'lib', tsconfigRaw: {}, define: { 'process.env.NODE_ENV': '"production"' },
  });
  bundles[name] = result.outputFiles[0].text;
}
const names = Object.keys(bundles);
const gzip = Object.fromEntries(names.map(n => [n, n.startsWith('waapi') ? 0 : gzipSync(bundles[n], { level: 9 }).length]));
const median = xs => {
  const sorted = xs.filter(Number.isFinite).sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length ? ((sorted[Math.ceil(mid) - 1] + sorted[Math.floor(mid)]) / 2).toFixed(2) : '—';
};
const browser = await chromium.launch();
try {
  const bundleHashes = Object.fromEntries(names.map(name => [name, sha256Bytes(bundles[name])]));
  const report = { chromium: browser.version(), versions, gzip, bundleHashes, results: [] };
  console.log(`Chromium ${report.chromium}`, versions, '\ngzip (bytes)', gzip);
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.route('http://localhost/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><body>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  }));
  const cdp = await page.context().newCDPSession(page);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  async function run(input) {
    await page.goto('http://localhost/');
    await page.addScriptTag({ content: bundles[input.name] });
    const trial = input.scenario.startsWith('spring-') ? springScene : scene;
    if (input.mode === 'poses') {
      const sample = await page.evaluate(trial, input);
      return trial === scene ? measure(input.scenario, sample) : sample;
    }
    const events = [];
    const collect = ({ value }) => { for (const event of value) events.push(event); };
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', categories: 'toplevel,blink.user_timing' });
    cdp.on('Tracing.dataCollected', collect);
    let sample;
    try {
      sample = await page.evaluate(trial, input);
    } finally {
      const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.end');
      const { dataLossOccurred } = await done;
      cdp.off('Tracing.dataCollected', collect);
      if (dataLossOccurred) throw new Error('incomplete trace');
    }
    const timing = taskTime(events);
    return { ...sample, ...timing, perRequest: timing.total / sample.calls.length };
  }
  for (const count of counts) for (const scenario of scenarios) {
    const spring = scenario.startsWith('spring-');
    const ids = spring ? ['waapi', 'lab'] : names.filter(n =>
      n === 'waapi-retime' ? scenario.startsWith('reverse') : n !== 'waapi-reuse' || !scenario.startsWith('start'));
    const orders = makeRoundRobinOrders(ids, rounds, 42);
    const rows = Object.fromEntries(ids.map(n => [n, { idle: [], busy: [], poses: [] }]));
    for (const order of orders) for (const mode of ['idle', 'busy', 'poses']) for (const name of order) {
      const sample = await run({ name, scenario, count, mode });
      sample.errors.push(...pageErrors.splice(0));
      rows[name][mode].push(sample);
    }
    report.results.push({ count, scenario, orders, rows });
    console.log(`\n${scenario} ×${count} (ms)   main/request idle busy | longest idle busy | call idle busy |`,
      spring ? 'effects keys | error px | max gap' : 'first finish | active | skew pp | max gap');
    for (const [name, { idle, busy, poses }] of Object.entries(rows)) {
      const errors = [...new Set([...idle, ...busy, ...poses].flatMap(r => r.errors))];
      const pair = key => [idle, busy].map(runs => median(runs.flatMap(r => r[key])).padStart(7)).join(' ');
      const med = key => median(poses.map(r => r[key])).padStart(6);
      const sum = key => poses.reduce((n, r) => n + r[key], 0);
      const max = key => Math.max(...poses.map(r => r[key])).toFixed(2).padStart(7);
      console.log(name.padEnd(14), pair('perRequest'), '|', pair('longest'), '|', pair('calls'), '|',
        ...(spring ? [med('effects'), med('keys'), '|', max('worst')] :
          [med('firstMs'), med('finishMs'), '|', `${sum('useful')}/${sum('frames')}`, '|', max('maxSkew')]), '|', max('maxGap'),
        errors.length ? `INVALID: ${errors.join(', ')}` : '');
      if (errors.length && name === 'lab') process.exitCode = 1;
    }
    if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(report));
  }
} finally {
  await browser.close();
}
