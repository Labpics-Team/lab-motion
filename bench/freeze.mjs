/** node bench/freeze.mjs — compositor pixels during a blocked renderer, not elapsed JS time. */
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { PNG } from 'pngjs';
import { sha256Bytes } from './provenance.mjs';

const code = (await build({ stdin: { contents: `export { animate, sequence } from '@labpics/motion'`, resolveDir: process.cwd() },
  format: 'iife', globalName: 'motion', minify: true, bundle: true, write: false, platform: 'browser', tsconfigRaw: {} })).outputFiles[0].text;

// All three markers follow the same non-uniform, reversing path. Native motion must cross the bend.
async function scene(sequence) {
  const [control, fixed, card] = Array.from({ length: 3 }, () => document.body.appendChild(document.createElement('div')));
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const x = () => card.getBoundingClientRect().left;
  await frame(); await frame();
  const start = document.timeline.currentTime, points = [0, 480, 120], duration = 1600;
  const reference = control.animate({ transform: points.map(x => `translateX(${x}px)`), offset: [0, .375, 1] }, duration);
  reference.startTime = start;
  // Negative control: a JS-only renderer should stand still even though its clock advances.
  const step = t => {
    const ms = t - start;
    fixed.style.transform = `translateX(${ms <= 600 ? ms * .8 : 480 - .36 * (ms - 600)}px)`;
    if (ms < duration) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  const run = sequence ? motion.sequence([[card, { x: 480 }, { duration: 600, ease: 'linear' }],
    [card, { x: 120 }, { duration: 1000, ease: 'linear' }]]) :
    motion.animate(card, { x: points }, { duration, times: [0, .375, 1], ease: 'linear' });
  await reference.ready;
  while (await frame() - start < 130) { /* allow the compositor to commit the layers */ }
  const before = x(), effects = card.getAnimations().length;
  const from = performance.now();
  while (performance.now() - from < 900) { /* deliberately block the page */ }
  const to = performance.now();
  await frame();
  const resumed = x(), next = motion.animate(card, { x: 42 }, { duration: 200, ease: 'linear' });
  await Promise.resolve();
  const takeover = x();
  run.finish();
  next.pause(); next.seek(100);
  const held = x(); next.stop();
  await reference.finished;
  await frame(); await frame();
  return { from: performance.timeOrigin + from, to: performance.timeOrigin + to, before, effects,
    resumed, takeover, held, after: x(), statuses: (await Promise.all([run.finished, next.finished])).map(r => r.status),
    remaining: document.getAnimations().length };
}

function sample({ timestamp, data }, start) {
  const { width, data: pixels } = PNG.sync.read(Buffer.from(data, 'base64'));
  const left = y => {
    for (let x = 0; x < width; x++) if (pixels[4 * (y * width + x)] < 80) return x;
    throw Error('missing marker');
  };
  return { ms: Math.round(timestamp - start), waapi: left(10), raf: left(50), lab: left(90) };
}

const browser = await chromium.launch();
try {
  const report = { chromium: browser.version(), bundle: sha256Bytes(code), cases: [] };
  for (const kind of ['animate', 'sequence']) {
    const page = await browser.newPage({ viewport: { width: 520, height: 120 }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><style>body{margin:0}div{width:20px;height:20px;margin-bottom:20px;background:black}</style><body>`);
    await page.addScriptTag({ content: code });
    const session = await page.context().newCDPSession(page), captures = [];
    session.on('Page.screencastFrame', ({ metadata, data, sessionId }) => {
      void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      captures.push({ timestamp: metadata.timestamp * 1000, data });
    });
    await session.send('Page.startScreencast', { format: 'png' });
    const state = await page.evaluate(scene, kind === 'sequence');
    await session.send('Page.stopScreencast');
    await page.close();
    const frames = captures.filter(({ timestamp: t }) => t > state.from + 50 && t < state.to - 50)
      .map(capture => sample(capture, state.from));
    const peak = Math.max(...frames.map(f => f.waapi));
    const observable = frames.length >= 8 && peak - frames[0].waapi > 150 && peak - frames.at(-1).waapi > 70 &&
      frames.every(f => f.raf === frames[0].raf);
    const errors = [];
    if (!observable) errors.push('unresolved controls');
    else if (frames.some(f => Math.abs(f.lab - f.waapi) > 2)) errors.push('trajectory during block');
    if (Math.abs(state.resumed - state.takeover) > .1 || Math.abs(state.held - (state.takeover + 42) / 2) > .1 ||
        state.after !== state.held || state.remaining || state.statuses.join() !== 'stopped,stopped') errors.push('handoff or cleanup');
    report.cases.push({ kind, errors, state, frames });
    if (errors.length) process.exitCode = 1;
  }
  console.log(JSON.stringify(report));
} finally { await browser.close(); }
