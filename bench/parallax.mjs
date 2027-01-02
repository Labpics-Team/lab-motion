// node bench/parallax.mjs > parallax.json
// One pointer and one spring drive all layers. Compare the same plane and N effects.
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { build, version } from 'esbuild';
import { summarizeDistribution } from '../scripts/bench-support.mjs';
import { makeRoundRobinOrders } from './order.mjs';
import { sha256Bytes, sha256File } from './provenance.mjs';

const counts = [1, 100, 500], warmup = 12, frames = 48;
const input = Array.from({ length: warmup + frames }, (_, i) =>
  Math.round(100 * Math.sin((i + 1) * 0.21) + 24 * Math.sin((i + 1) * 0.56)));
const flags = { bundle: true, minify: true, treeShaking: true, write: false,
  platform: 'browser', target: 'es2022', format: 'iife', globalName: 'motion', tsconfigRaw: {} };

const bundle = (await build({ ...flags, stdin: {
  contents: "export { createBenchClock } from './scripts/bench-support.mjs';" +
    "export { MotionValue } from '@labpics/motion/driver';" +
    "export { createParallax } from '@labpics/motion/behaviors';",
  resolveDir: resolve(import.meta.dirname, '..'),
} })).outputFiles[0].text;

async function track({ kind, count, input, warmup, memory }) {
  if (!crossOriginIsolated) throw new Error('Expected high resolution clock');
  const now = performance.now.bind(performance), raf = window.requestAnimationFrame;
  const next = () => new Promise(resolve => raf.call(window, resolve));
  const clock = motion.createBenchClock();
  const dt = 1 / 60, omega = 20, decay = Math.exp(-omega * dt);
  const spring = { mass: 1, stiffness: omega ** 2, damping: 2 * omega };
  const grid = document.body;
  grid.style.cssText = 'margin:40px 130px;display:grid;grid-template-columns:repeat(25,40px);grid-auto-rows:30px';
  const nodes = Array.from({ length: count }, () => grid.appendChild(document.createElement('div')));
  for (const node of nodes) node.style.cssText = 'width:10px;height:10px;background:navy';
  const origins = nodes.map(node => node.getBoundingClientRect());
  const gains = nodes.map((_, i) => 1 - 0.7 * i / count);
  const gridStyle = grid.style.cssText, nodeStyle = nodes[0].style.cssText;

  function scrubber(node, transform = ['translateX(-128px)', 'translateX(128px)']) {
    const effect = node.animate({ transform }, { duration: 256, fill: 'both' });
    effect.pause();
    effect.currentTime = 128;
    return effect;
  }
  function sharedOutput() {
    if (kind === 'parallax') return motion.createParallax(grid, nodes.map((node, i) => [node, gains[i]]));
    if (kind === 'waapi-parent') {
      // x' = x + m31 * z. Seek the same shear as the behavior, on one paused parent effect.
      grid.style.transformStyle = 'preserve-3d';
      nodes.forEach((node, i) => { node.style.transform = `translateZ(${gains[i]}px)`; });
      const transform = [-128, 128].map(shear => {
        const matrix = new DOMMatrix();
        matrix.m31 = shear;
        return matrix.toString();
      });
      const effect = scrubber(grid, transform);
      return {
        move(x) { effect.currentTime = 128 + x; },
        dispose() {
          effect.cancel();
          grid.style.transformStyle = '';
          for (const node of nodes) node.style.transform = '';
        },
      };
    }
    const effects = nodes.map(node => scrubber(node));
    return {
      move(x) { for (let i = 0; i < count; i++) effects[i].currentTime = 128 + gains[i] * x; },
      dispose() { for (const effect of effects) effect.cancel(); },
    };
  }
  const startSetup = now();
  const source = new motion.MotionValue({ initial: 0, spring, clamp: false, requestFrame: clock.requestFrame });
  const output = sharedOutput();
  const off = source.onChange(x => output.move(x));
  grid.onpointermove = event => {
    const x = event.clientX - 640;
    source.setTarget(x);
  };

  const setupMs = now() - startSetup;
  const workMs = [], frameMs = [];
  let x = 0, v = 0, maxErrorPx = 0, maxErrorPxPerSec = 0;
  function check(i, rect) {
    const origin = origins[i], dx = rect.x - origin.x;
    const error = Math.max(Math.abs(dx - gains[i] * x), Math.abs(rect.y - origin.y),
      Math.abs(rect.width - origin.width), Math.abs(rect.height - origin.height));
    maxErrorPx = Math.max(maxErrorPx, error);
    maxErrorPxPerSec = Math.max(maxErrorPxPerSec, Math.abs(source.velocity - v));
    return error;
  }
  // Full-scene reads stay outside timed frames. Check the first move both at dispatch
  // and on the next browser frame, before another target can mask a jump.
  function checkScene(firstMove = false) {
    let worst = 0;
    nodes.forEach((node, i) => {
      const rect = node.getBoundingClientRect();
      if (firstMove && (rect.x - origins[i].x) * x <= 0) throw new Error(`${kind}: layer ${i} missed first move`);
      worst = Math.max(worst, check(i, rect));
    });
    return worst;
  }
  checkScene();
  const firstFrame = {};
  let stamp = await next();
  for (const [index, target] of input.entries()) {
    const probe = (index * 37) % count;
    const start = now();
    grid.dispatchEvent(new PointerEvent('pointermove', { clientX: 640 + target, buttons: 1, isPrimary: true }));
    clock.step();
    // One read forces browser style/layout for the batch. This is not paint latency.
    const actual = nodes[probe].getBoundingClientRect();
    const elapsed = now() - start;
    const distance = target - x;
    x += (1 - (1 + omega * dt) * decay) * distance + dt * decay * v;
    v = decay * (omega ** 2 * dt * distance + (1 - omega * dt) * v);
    check(probe, actual);
    if (index === 0) {
      firstFrame.expectedPx = x;
      firstFrame.actualPx = actual.x - origins[probe].x;
      firstFrame.maxErrorPx = checkScene(true);
    }
    const end = await next();
    if (index === 0) firstFrame.nextErrorPx = checkScene(true);
    if (index >= warmup) { workMs.push(elapsed); frameMs.push(end - stamp); }
    stamp = end;
  }
  checkScene();
  const effects = document.getAnimations().length;
  const expected = kind === 'waapi-parent' ? 1 : kind === 'waapi-nodes' ? count : 0;
  if (effects !== expected) throw new Error(`${kind}: expected ${expected} effects, found ${effects}`);
  async function finish() {
    const startCleanup = now();
    grid.onpointermove = null;
    off();
    source.destroy();
    output.dispose();
    clock.step();
    const cleanupMs = now() - startCleanup;
    await next();
    const pendingFrames = clock.requests - clock.executions, effectsAfter = document.getAnimations().length;
    if (grid.onpointermove || pendingFrames || effectsAfter) throw new Error(`${kind}: leaked work`);
    if (grid.style.cssText !== gridStyle || nodes.some(node => node.style.cssText !== nodeStyle)) {
      throw new Error(`${kind}: styles not restored`);
    }
    x = 0;
    const restoredErrorPx = Math.max(...nodes.map((node, i) => Math.abs(node.getBoundingClientRect().x - origins[i].x)));
    if (restoredErrorPx > 0.001) throw new Error(`${kind}: residual displacement ${restoredErrorPx}px`);
    grid.replaceChildren();
    grid.removeAttribute('style');
    return { setupMs, workMs, frameMs, cleanupMs, effects, effectsAfter, pendingFrames, restoredErrorPx,
      firstFrame, maxErrorPx, maxErrorPxPerSec };
  }
  return memory ? finish : finish();
}

const ids = ['parallax', 'waapi-parent', 'waapi-nodes'];
const browser = await chromium.launch();
const summary = [], samples = [], memory = [], errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'no-preference' });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } }));
  async function load(id, count) {
    await page.goto('http://localhost/');
    await page.addScriptTag({ content: bundle });
    return { kind: id, count, input, warmup };
  }
  function verify(id, count, result) {
    assert.deepEqual(errors, []);
    assert.ok(result.maxErrorPx <= 0.001, `${id} x${count}: ${result.maxErrorPx}px`);
    assert.ok(result.maxErrorPxPerSec < 1e-6, `${id}: velocity mismatch`);
  }
  for (const count of counts) {
    const orders = makeRoundRobinOrders(ids, ids.length, count);
    for (const [round, order] of orders.entries()) for (const id of order) {
      const result = await page.evaluate(track, await load(id, count));
      verify(id, count, result);
      samples.push({ id, count, round, ...result });
    }
    for (const id of ids) {
      const runs = samples.filter(s => s.id === id && s.count === count);
      const metric = name => summarizeDistribution(runs.flatMap(s => s[name]));
      const row = { count, id, runs: runs.length, workMs: metric('workMs'), frameMs: metric('frameMs'),
        setupMs: metric('setupMs'), cleanupMs: metric('cleanupMs'), effects: runs[0].effects,
        firstErrorPx: Math.max(...runs.flatMap(s => [s.firstFrame.maxErrorPx, s.firstFrame.nextErrorPx])),
        maxErrorPx: Math.max(...runs.map(s => s.maxErrorPx)) };
      summary.push(row);
      console.error(JSON.stringify(row));
    }
  }
  // Separately observe retained renderer heaps, not allocation rates or GPU memory.
  // The handle keeps the live scene reachable until the middle snapshot is captured.
  const cdp = await page.context().newCDPSession(page);
  async function snapshot() {
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize, embedderHeapUsedSize } = await cdp.send('Runtime.getHeapUsage');
    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
    return { jsBytes: usedSize, embedderBytes: embedderHeapUsedSize, nodes, jsEventListeners };
  }
  const count = Math.max(...counts);
  for (const id of ids) {
    const args = await load(id, count);
    const before = await snapshot();
    const finish = await page.evaluateHandle(track, { ...args, memory: true });
    const live = await snapshot();
    verify(id, count, await finish.evaluate(fn => fn()));
    await finish.dispose();
    memory.push({ id, count, before, live, after: await snapshot() });
  }
  await cdp.detach();
  console.log(JSON.stringify({ chromium: browser.version(), node: process.version, cpu: cpus()[0].model,
    esbuild: version, flags, hash: sha256Bytes(bundle), harness: sha256File(import.meta.filename), warmup, input,
    ids, summary, samples, memory }));
} finally {
  await browser.close();
}
