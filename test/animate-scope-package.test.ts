import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

it('новая public capability и её типы доступны через установленную export-границу', () => {
  expect(existsSync(join(root, 'dist/animate/index.d.ts')), 'сначала pnpm build').toBe(true);
  const dir = mkdtempSync(join(root, '.scope-types-'));
  try {
    const source = `
      import { createAnimateScope, type AnimateScope, type AnimateScopeRoot, type AnimateControls } from '@labpics/motion/animate';
      const host: AnimateScopeRoot = document.createElement('section');
      const scope: AnimateScope = createAnimateScope(host);
      createAnimateScope(document); createAnimateScope(document.createElement('div').attachShadow({mode: 'open'}));
      const control: AnimateControls = scope.animate('.item', { x: [0, 100] }, { duration: 100 });
      control.pause(); control.seek(40); control.play(); void control.finished;
      scope.animate('.item', { x: [0, 100, 40] }, { times: [0, .3, 1], ease: [t => t, t => t * t] });
      // @ts-expect-error одного кадра недостаточно
      scope.animate('.item', { x: [0] });
      scope.destroy();
      // @ts-expect-error у scope нет второго playback API
      scope.play();
      // @ts-expect-error root обязан иметь querySelectorAll
      createAnimateScope({});
      // @ts-expect-error входы scope сохраняют типы animate
      scope.animate('.item', { x: [0, 100] }, { duration: 'slow' });
      // @ts-expect-error выбор области не даёт object-target capability
      scope.animate(1, { opacity: 1 });
    `;
    const file = join(dir, 'consumer.mts'); writeFileSync(file, source);
    const program = ts.createProgram([file], { noEmit: true, strict: true, skipLibCheck: true,
      module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022, types: ['node'], lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] });
    const diagnostics = ts.getPreEmitDiagnostics(program);
    expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
    // Положительный ESM/CJS/SSR consumer использует реальный self-export пакета;
    // DOM globals отсутствуют, scope создаётся только с переданным query-host.
    const smoke = `const m=require('@labpics/motion/animate');
      const s=m.createAnimateScope({querySelectorAll(){return []}});s.destroy();
      s.animate('.late',new Proxy({},{get(){throw Error('late input')}})).finished.then(()=>console.log('scope-package: PASS'));`;
    expect(execFileSync(process.execPath, ['-e', smoke], { cwd: root, encoding: 'utf8', timeout: 30_000 })).toContain('scope-package: PASS');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each(['import', 'require'])('%s: несколько кадров используют общую шкалу и добираются до последней точки', mode => {
  const load = mode === 'import' ? `await import('@labpics/motion/animate')` : `require('@labpics/motion/animate')`;
  const code = `const {animate} = ${load};
    let width;
    const el = { style: {getPropertyValue(){return ''}, setProperty(key, v){width=v}} };
    const run = animate(el, {width:['0px','80px','20px','60px']}, {
      duration:400, times:[0,.25,.25,1], ease:[t=>t,t=>t,t=>t*t], requestFrame:()=>1
    });
    run.pause(); run.seek(100); if(width!=='20px') throw Error(width);
    run.seek(250); if(width!=='30px') throw Error(width);
    run.seek(400); run.finished.then(()=>console.log(width));`;
  expect(execFileSync(process.execPath, [mode === 'import' ? '--input-type=module' : '--input-type=commonjs', '-e', code],
    { cwd: root, encoding: 'utf8', timeout: 10_000 }).trim()).toBe('60px');
});

it('scope вырезается из обычного animate consumer; использование scope — positive control', async () => {
  const file = join(root, 'dist/animate/index.js');
  expect(existsSync(file), 'сначала pnpm build').toBe(true);
  const emit = async (name: string) => {
    const output = await build({ stdin: { contents: `import {${name}} from ${JSON.stringify(file)}; console.log(${name});`, resolveDir: root },
      bundle: true, minify: true, format: 'esm', platform: 'browser', write: false });
    return output.outputFiles[0]!.text;
  };
  const ordinary = await emit('animate'); const scoped = await emit('createAnimateScope');
  expect(ordinary).not.toContain('scope: querySelectorAll() required');
  expect(ordinary).not.toContain('scope cleanup');
  expect(scoped).toContain('scope: querySelectorAll() required');
  expect(scoped).toContain('scope cleanup');
});
