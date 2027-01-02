import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { installMotion } from '../browser/fixtures/package-consumer.mjs';
import { typescriptRecipe } from '../browser/fixtures/recipe.js';

it('настоящий tarball: ESM/CJS/types/SSR и буквальный DOM-рецепт доступны потребителю', () => {
  expect(existsSync('dist/presence/index.js')).toBe(true);
  const work = mkdtempSync(join(tmpdir(), 'presence-consumer-'));
  try {
    const installed = installMotion(work);
    writeFileSync(join(work, 'consumer.mjs'), `
import assert from 'node:assert/strict';
import { createPresenceTransition } from '@labpics/motion/presence';
import { createRequire } from 'node:module';
import { springCSS } from '@labpics/motion/compositor';
import { createCompositorFollow } from '@labpics/motion/compositor/follow';
const require = createRequire(import.meta.url);
const cjs = require('@labpics/motion/presence');
assert.equal(typeof document, 'undefined');
for (const [create, follow, css] of [
  [createPresenceTransition, createCompositorFollow, springCSS],
  [cjs.createPresenceTransition, require('@labpics/motion/compositor/follow').createCompositorFollow, require('@labpics/motion/compositor').springCSS],
]) {
  const p = create();
  assert.deepEqual(await p.setPresent(true), { status: 'finished', present: true });
  p.destroy(); assert.equal(p.state, 'destroyed');
  const spring = { response: 420, bounce: .2 };
  assert.match(css(spring), /^[0-9]+ms linear\\(0,/);
  const frames = [];
  const panel = follow({ property: 'transform', from: 0, to: 1, spring, apply() {},
    requestFrame(cb) { return frames.push(cb); } });
  let gone = 0;
  const screen = create({ initiallyPresent: true, onGone() { gone++; },
    exit() { panel.retarget(1); return panel; } });
  const old = screen.setPresent(false);
  panel.beginFollow({ timeStamp: 10 });
  panel.follow(.25, { timeStamp: 65 });
  assert.equal((await old).status, 'superseded');
  assert.equal(gone, 0);
  const final = screen.setPresent(false);
  for (let i = 0; i < 300 && frames.length; ++i) frames.shift()();
  assert.equal(frames.length, 0);
  assert.equal((await final).status, 'finished');
  assert.equal(gone, 1);
  assert.equal(panel.value, 1);
  screen.destroy(); panel.destroy();
}
console.log('presence-consumer: PASS');
`);
    expect(execFileSync(process.execPath, [join(work, 'consumer.mjs')], { encoding: 'utf8', timeout: 30_000 })).toContain('presence-consumer: PASS');
    const docs = readFileSync(join(installed, 'docs/recipes.md'), 'utf8');
    const recipe = typescriptRecipe(docs, 'bindAnimatedDialog');
    expect(recipe).toBeTruthy();
    writeFileSync(join(work, 'recipe.ts'), recipe);
    writeFileSync(join(work, 'consumer.ts'), `
import { createPresenceTransition } from '@labpics/motion/presence';
import type { PresenceAnimation, PresenceTransitionResult } from '@labpics/motion/presence';
import { animate } from '@labpics/motion/animate';
import { createCompositorFollow, type CompositorFollow } from '@labpics/motion/compositor/follow';
import { CompositorSpring, springCSS } from '@labpics/motion/compositor';
import { MotionValue } from '@labpics/motion/driver';
const spring = { response: 420, bounce: .2 };
const css: string = springCSS(spring);
const opts = { spring, property: 'transform', from: 0, to: 1, target: document.body, apply() {} };
const panel: CompositorFollow = createCompositorFollow(opts);
declare const event: PointerEvent;
panel.beginFollow(event); panel.follow(.2, event); panel.settle(1, event);
panel.handoffToCompositor(1);
const pending: Promise<{ readonly status: 'finished' | 'stopped' }> = panel.finished;
const all: PresenceAnimation[] = [panel, new CompositorSpring(opts), new MotionValue({ initial: 0, spring })];
createPresenceTransition({ exit: () => all });
// @ts-expect-error a spring cannot mix response and physical coefficients
springCSS({ response: 420, mass: 1, stiffness: 100, damping: 20 });
const p = createPresenceTransition({ enter: () => animate(document.body, { opacity: 1 }) });
const promise: Promise<PresenceTransitionResult> = p.setPresent(true);
const native: PresenceAnimation = document.body.animate({ opacity: [0, 1] });
createPresenceTransition({ exit: () => [native] });
// @ts-expect-error an async factory loses ownership of effects created after interruption
createPresenceTransition({ enter: async () => native });
// @ts-expect-error a promise without cancel is not an owned animation
createPresenceTransition({ enter: () => ({ finished: Promise.resolve() }) });
// @ts-expect-error boolean is intentional, not coercion of app state
p.setPresent('false');
void promise;
`);
    const tsc = resolve(dirname(require.resolve('typescript/package.json')), 'bin/tsc');
    execFileSync(process.execPath, [tsc, '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'ES2022', '--skipLibCheck', 'false', join(work, 'recipe.ts'), join(work, 'consumer.ts')], { cwd: work, encoding: 'utf8', timeout: 30_000 });
  } finally { rmSync(work, { recursive: true, force: true }); }
}, 60_000);
