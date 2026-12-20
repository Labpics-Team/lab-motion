import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, it } from 'vitest';
import ts from 'typescript';
import ts5 from 'typescript5';
import { rootRecipe } from '../browser/fixtures/scope-recipes.mjs';

let work = '', installed: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'lab-motion-api-'));
  try {
    execFileSync('pnpm', ['pack', '--pack-destination', work], { cwd: resolve('.'), stdio: 'pipe' });
    const archive = readdirSync(work).find(name => name.endsWith('.tgz'))!;
    installed = join(work, 'node_modules/@labpics/motion'); mkdirSync(installed, { recursive: true });
    execFileSync('tar', ['-xzf', join(work, archive), '--strip-components=1', '-C', installed]);
    writeFileSync(join(work, 'package.json'), JSON.stringify({ type: 'module' }));
    for (const fixture of ['motion-production-retention.mjs', 'motion-layout-pending.mjs', 'motion-target-caps.mjs', 'motion-root-caps.mjs']) {
      copyFileSync(resolve('test/fixtures', fixture), join(work, fixture));
    }
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}, 60_000);
afterAll(() => { if (work) rmSync(work, { recursive: true, force: true }); });

it('установленный пакет предоставляет один root API, одинаковые ESM/CJS и точные типы', () => {
    const metadata = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
    expect(metadata.exports['.'].import.default).toBe('./dist/motion/index.js');
    writeFileSync(join(work, 'probe.mjs'), `
      import assert from 'node:assert/strict';
      import {createRequire} from 'node:module';
      const require=createRequire(import.meta.url);
      const keys=['MotionError','animate','bindPointer','layout','playhead','reveal','scope','sequence','snap','value'];
      for (const module of [await import('@labpics/motion'),require('@labpics/motion')]) {
        assert.deepEqual(Object.keys(module).sort(),keys);
        const c=module.animate([], {}, {duration:10});
        assert.deepEqual(await c.finished,{status:'finished'});
        c.stop(); c.seek(NaN); c.finish();
        const v=module.value(2); v.set(3); assert.equal(v.get(),3);
        const motion=module.playhead(v.animate([3,5],{duration:1000})); motion.pause(); motion.seek(250);
        assert.equal(motion.time,250); assert.equal(v.get(),3.5);
        motion.timeScale=.5; motion.reverse(); assert.equal(motion.timeScale,-.5);
        assert.equal(motion.state,'paused'); motion.finish(); assert.equal(v.get(),5);
        v.dispose();
        const s=module.scope({querySelectorAll(){return []}}); s.dispose();
        const stopped=s.animate({get style(){throw Error('stale')}},{get x(){throw Error('stale')}});
        assert.deepEqual(await stopped.finished,{status:'stopped'});
        assert.deepEqual(await module.sequence([]).finished,{status:'finished'});
      }
      console.log('root ESM/CJS PASS');
    `);
    const child = spawnSync(process.execPath, ['probe.mjs'], { cwd: work, encoding: 'utf8', timeout: 15_000 });
    expect(child.status, child.stdout + child.stderr).toBe(0);
    const source = `import {animate, reveal, snap, bindPointer, scope, sequence, layout, value, playhead, type Playback, type MotionPlayback, type MotionResult} from '@labpics/motion';
import {createDrag, createPan, createPress} from '@labpics/motion/gestures';
const element=document.createElement('div');
bindPointer(element, createDrag({axis: 'x'})).dispose();
bindPointer(element, createPan()).dispose();
bindPointer(element, createPress()).dispose();
// @ts-expect-error a custom recognizer has to handle cancellation
bindPointer(element, {pointerDown() {}, pointerMove() {}, pointerUp() {}});
const a:Playback=animate(element,{x:[0,100,0]},{duration:200,ease:'ease-out'});
const cards = reveal('.card', {stagger:35});
cards.dispose();
const sheet = snap(document.createElement('button'), [[element, { y:[526,0] }]]);
sheet.to(1);
// @ts-expect-error exactly two poses
sheet.to(2);
sheet.dispose();
const b:MotionPlayback=playhead(animate(element,{x:200},{spring:{response:280,bounce:.1}}));
const position:number|undefined=b.time;const speed:number|undefined=b.timeScale;
b.timeScale=0.5;b.reverse();void position;void speed;
// @ts-expect-error a requested speed must be a finite number at runtime, never undefined
b.timeScale=undefined;
// @ts-expect-error time is read-only; seek owns repositioning
b.time=20;
// @ts-expect-error layout does not expose reversible mutation
layout(element,()=>{}).reverse();
const area=scope(element); area.on(element,'click',e=>{const x:number=e.clientX;void x});
sequence([[element,{x:100},{at:0,duration:200}]]);
layout(element,async()=>{element.classList.add('expanded')},{duration:100});
const v=value(1);v.animate(2);v.dispose();
a.finished.then((r:MotionResult)=>{if(r.status==='finished')element.remove()});
// @ts-expect-error modes are exclusive
animate(element,{x:1},{duration:200,spring:{response:200}});
// @ts-expect-error coordinate is numeric
animate(element,{x:1},{spring:{response:'slow'}});
// @ts-expect-error direct host clock belongs to tests
animate(element,{x:1},{requestFrame:()=>0});
// @ts-expect-error controls expose one stop
b.cancel();
// @ts-expect-error invalid easing name
animate(element,{x:1},{ease:'infinite'});
area.dispose();`;
    const file = join(work, 'consumer.ts'); writeFileSync(file, source);
    const guide = readFileSync(join(installed, 'docs/getting-started.md'), 'utf8');
    const example = rootRecipe(guide);
    expect(rootRecipe(guide.replaceAll('\n', '\r\n'))).toBe(example);
    const exampleFile = join(work, 'example.ts'); writeFileSync(exampleFile, example!);
    for (const compiler of [ts, ts5]) {
      const program = compiler.createProgram([file, exampleFile], { noEmit: true, strict: true, skipLibCheck: false, target: compiler.ScriptTarget.ES2022,
        module: compiler.ModuleKind.NodeNext, moduleResolution: compiler.ModuleResolutionKind.NodeNext, types: [], lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'] });
      expect(compiler.getPreEmitDiagnostics(program).map(d => compiler.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
    }
}, 60_000);

it.each(['esm', 'cjs'])('packed root ограничивает список целей до эффектов и сохраняет соседние controls (%s)', format => {
  const result = spawnSync(process.execPath, ['motion-target-caps.mjs', format],
    { cwd: work, encoding: 'utf8', timeout: 15_000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const proof = JSON.parse(result.stdout.trim());
  expect(proof).toMatchObject({ format, cap: 100_000, checks: 19, pendingFrames: 0 });
  expect(proof.receipts).toHaveLength(19);
}, 20_000);

it.each(['esm', 'cjs'])('packed root сохраняет ранние лимиты properties, values и sequence до эффектов (%s)', format => {
  const result = spawnSync(process.execPath, ['motion-root-caps.mjs', format],
    { cwd: work, encoding: 'utf8', timeout: 15_000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const proof = JSON.parse(result.stdout.trim());
  expect(proof).toMatchObject({ format, cap: 100_000, checks: 36, pendingFrames: 0 });
  expect(proof.receipts).toHaveLength(36);
}, 20_000);

it.each(['esm', 'cjs'])('10 000 жизненных циклов release удержанных controllers освобождают компоненты (%s)', format => {
  const result = spawnSync(process.execPath, ['--expose-gc', 'motion-production-retention.mjs', '@labpics/motion', '', format],
    { cwd: work, encoding: 'utf8', timeout: 90_000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const proof = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  expect(proof.cycles).toBe(10_000); expect(proof.retainedComponents).toBe(0); expect(proof.frames).toBe(0);
  expect(proof.nativeCreated).toBeGreaterThan(0); expect(proof.nativeCreated).toBe(proof.nativeRemoved);
  expect(proof.positiveControl).toBe(true);
}, 100_000);


it.each(['esm', 'cjs'])('отменённый layout освобождает root до завершения обновления приложения (%s)', format => {
  const result = spawnSync(process.execPath, ['--expose-gc', 'motion-layout-pending.mjs', '@labpics/motion', '', format],
    { cwd: work, encoding: 'utf8', timeout: 15_000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
}, 20_000);

it.each(['esm', 'cjs'])('packed playhead сохраняет controls без удержания уничтоженных компонентов (%s)', format => {
  const result = spawnSync(process.execPath, ['--expose-gc', 'motion-production-retention.mjs', '@labpics/motion', 'playhead', format],
    { cwd: work, encoding: 'utf8', timeout: 90_000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const proof = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  expect(proof.transport).toBe(true); expect(proof.cycles).toBe(10_000);
  expect(proof.retainedComponents).toBe(0); expect(proof.frames).toBe(0);
  expect(proof.nativeCreated).toBeGreaterThan(0); expect(proof.nativeCreated).toBe(proof.nativeRemoved);
  expect(proof.positiveControl).toBe(true);
}, 100_000);
