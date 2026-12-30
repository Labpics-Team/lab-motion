import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { readGuides } from '../scripts/api-manifest.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

it('publishes only resolvable exports with their call forms, units, options and lifecycle', async () => {
  // Use Node's actual package conditions, not Vitest's bundled peer bindings.
  const dir = mkdtempSync(join(tmpdir(), 'motion-api-'));
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { emitApiManifest } from './scripts/api-manifest.mjs'; await emitApiManifest(process.argv[1]);`, dir]);
    const read = (name: string) => readFileSync(join(dir, name), 'utf8');
    const api = JSON.parse(read('api-manifest.json'));
    const schema = JSON.parse(read('api-manifest.schema.json'));
    expect(api.format).toBe(schema.properties.format.const);
    expect(api.version).toBe(pkg.version);
    expect(Object.keys(api.entries)).toEqual(Object.keys(pkg.exports));
    expect(api.tokens).toEqual(JSON.parse(JSON.stringify(await import('@labpics/motion/tokens'))));
    expect(api.springPresets).toEqual((await import('@labpics/motion/spring')).springPresets);
    const index = read('llms.txt'), full = read('llms-full.txt');
    for (const key of Object.keys(pkg.exports)) {
      const { symbols, runtime, typeOnly, examples } = api.entries[key];
      expect(index).toContain(pkg.name + key.slice(1) + ' ·');
      expect(Object.keys(symbols).sort()).toEqual([...runtime, ...typeOnly].sort());
      for (const name of Object.keys(symbols)) {
        const s = symbols[name];
        for (const ref of s.references ?? []) expect(api.entries[ref.key].symbols[ref.name]).toBeDefined();
        for (const sig of s.signatures ?? []) expect(full).toContain(sig.call);
        for (const m of s.members ?? []) expect(m.declaration).not.toMatch(/^(private|protected) /);
      }
      for (const e of examples) expect(api.pages[e.href.split('#')[0]]).toBeTruthy();
    }
    const symbols = (key: string) => api.entries[key].symbols;
    expect(symbols('./utils').clamp.signatures.map((s: { parameters: string[] }) => s.parameters.length)).toEqual([2, 3]);
    expect(symbols('./timeline').createTimeline.signatures).toHaveLength(3);
    expect(symbols('./driver').MotionValue.signatures[0].call).toMatch(/^new MotionValue\(/);
    expect(symbols('.').MotionValue.signatures).toBeUndefined();
    expect(symbols('.').MotionOptions.definition).toContain('duration?: never');
    expect(symbols('.').MotionOptions.guide.text).toContain('Время в миллисекундах');
    for (const { key, name, importGzipBytes } of api.tasks) {
      expect(api.entries[key].runtime).toContain(name);
      expect(importGzipBytes).toBeGreaterThan(0);
      expect(index).toContain(`${name} из ${pkg.name + key.slice(1)} · ${importGzipBytes} Б gzip`);
      if (key === '.') expect(importGzipBytes).toBeLessThan(api.entries[key].esmGzipBytes);
    }
    expect(symbols('./compositor/follow').CompositorFollow.notes.join(' ')).toContain('timeStamp');
    expect(symbols('.').MotionOptions.members).toContainEqual(expect.objectContaining({ name: 'delay', description: expect.stringMatching(/миллисекунд/i) }));
    expect(symbols('./spring').FromBounceOptions.members).toContainEqual(expect.objectContaining({ name: 'duration', description: expect.stringMatching(/секунд/) }));
    const follow = symbols('./compositor/follow').CompositorFollow;
    expect(follow.members).toContainEqual(expect.objectContaining({ name: 'finished', declaration: expect.stringContaining('Promise<MotionResult>') }));
    expect(follow.members).toContainEqual(expect.objectContaining({ name: 'beginFollow', declaration: expect.stringContaining('timeStamp') }));
    expect(full).not.toMatch(/\b(InputTime|MotionCommon|StateKey|SpringOptions)\b|[\\/]dist[\\/].*\.d\.ts/);
    expect(symbols('./animate').animate.stability).toBe('deprecated');
    expect(symbols('./animate').animate.tags).toContainEqual(expect.stringMatching(/^@deprecated .*@labpics\/motion/));
    expect(symbols('.').animate.stability).toBeUndefined();
    expect(api.entries['.'].examples).toContainEqual(expect.objectContaining({ names: ['animate'], href: expect.stringMatching(/^api\.md#animate-/) }));
    expect(Object.keys(api.tiers).sort()).toEqual(symbols('./compositor').CompositorTier.definition.replaceAll("'", '').split(' | ').sort());
    expect(api.errors.LM089.reason).toBeTruthy();
    expect(api.migrations).toContainEqual(expect.objectContaining({ from: expect.stringContaining('createAnimateScope'), to: expect.stringContaining('scope(root)') }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);

it('typechecks each linked example separately against package exports and rejects invalid options', async () => {
  const { examples } = await readGuides(pkg);
  const files = new Map<string, string>();
  const add = (file: string, source: string) => files.set(resolve(file).replaceAll('\\', '/'), source);
  for (const { file, source } of examples) add(file, source);
  expect(files.size).toBeGreaterThan(0);
  add('docs/invalid-options.ts', `
    import { animate } from '@labpics/motion';
    import { MotionParamError } from '@labpics/motion/driver';
    // @ts-expect-error Timed and spring movement are exclusive.
    animate('.card', { x: 4 }, { spring: {}, duration: 120 });
    // @ts-expect-error Physical and perceptual models cannot be combined.
    animate('.card', { x: 4 }, { spring: { response: 300, mass: 1, stiffness: 170, damping: 26 } });
    // @ts-expect-error Error codes are not arbitrary strings.
    const code: MotionParamError['code'] = 'wrong';
  `);
  const options = { module: ts.ModuleKind.NodeNext, jsx: ts.JsxEmit.ReactJSX, types: [], skipLibCheck: true,
    strict: true, noImplicitAny: false, allowJs: true, checkJs: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = file => files.get(file) ?? read(file);
  const program = ts.createProgram([...files.keys()], options, host);
  expect(ts.formatDiagnostics(ts.getPreEmitDiagnostics(program), host)).toBe('');
}, 30_000);
