import { describe, expect, it } from 'vitest';
import { parseAstAsync } from 'vite';
import { motionCompiler } from '../src/compiler/vite/index.js';
import { presetToWaapi, type PresetSpec } from '../src/presets/index.js';

const header = `import { presetToWaapi } from '@labpics/motion/presets';\n`;
async function transform(code: string) {
  const ast = await parseAstAsync(code);
  return motionCompiler().transform.call({ parse: () => ast, warn: msg => { throw Error(msg); } }, code, '/app/test.js');
}

describe('presetToWaapi: статические треки без браузерного sampler', () => {
  it.each([3, 4, 11])('совпадает с публичной конверсией N=%i', async n => {
    const values = Array.from({ length: n }, (_, i) => i % 2 ? -40 : i * 3);
    const times = n === 4 ? [0, 0.25, 0.25, 1] : n === 3 ? [0, 0.13, 1] : undefined;
    const spec: PresetSpec = { duration: 0.8, delay: 0.04, repeat: 2, repeatType: 'reverse', tracks: [
      { property: 'x', values, times }, { property: 'rotate', values },
      { property: 'opacity', values: [0, 1, 1, 0] }, { property: 'progress', values, times },
    ] };
    const source = header + `export const make = () => presetToWaapi(${JSON.stringify(spec)});`;
    const result = await transform(source);
    expect(result!.code).not.toContain('presetToWaapi(');
    expect(result!.code).not.toContain('compiler/runtime');
    expect(result!.map.mappings.split(';')).toHaveLength(result!.code.split('\n').length);
    const js = result!.code.slice(header.length);
    const { make } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(js)}`);
    expect(make()).toStrictEqual(presetToWaapi(spec));
    expect(make().keyframes).not.toBe(make().keyframes);
  });

  const valid = `presetToWaapi({duration:1, tracks:[{property:'x',values:[1,2,3]}]})`;
  it.each(['[0,,1]', '[0,...more]', '[1,x,3]', '[1,2,3], easing: x => x*x', '[1,2,3], times:[0,1]',
    '[1,2,3], values:[0,1]', '[1,2,3], get easing() { return fn }'])('не меняет динамику и ошибки %s', async values => {
    const call = valid.replace('[1,2,3]', values);
    const result = await transform(header + `const dynamic = ${call}; const known = ${valid};`);
    expect(result!.code).toContain(call);
    expect(result!.code).not.toContain(valid);
  });
  it('совмещает обе оптимизации и сохраняет порядок вычисления цели', async () => {
    const source = header + `import { animate } from '@labpics/motion/native';\n`
      + `animate(target(${valid}), { opacity: 1 }, { delay: 50 });`;
    const result = await transform(source);
    expect(result!.code).toContain('__labMotionNativeCompiled(target(({"keyframes":');
    expect(result!.code.match(/target\(/g)).toHaveLength(1);
    expect(result!.map.mappings.split(';')).toHaveLength(result!.code.split('\n').length);
    await expect(parseAstAsync(result!.code)).resolves.toBeDefined();
  });

  it('не затрагивает затенённый импорт и вызовы полного фасада', async () => {
    expect(await transform(header + `function run(presetToWaapi){return ${valid}}`)).toBeUndefined();
    expect(await transform(header + `run()\n${valid}.keyframes`)).toBeUndefined();
    for (const subpath of ['', '/animate']) {
      expect(await transform(`import { animate } from '@labpics/motion${subpath}'; animate(el,{x:[0,1,0]},{duration:120});`)).toBeUndefined();
    }
  });
});
