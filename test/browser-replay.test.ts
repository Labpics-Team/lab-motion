import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { bashExecutable } from './helpers/bash.js';

const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
const api = createRequire(import.meta.url).resolve('@playwright/test');
const reporter = fileURLToPath(new URL('../browser/fixtures/replay-reporter.ts', import.meta.url));
const dependencies = fileURLToPath(new URL('../node_modules', import.meta.url));

it('replays one failed browser declaration from a real Playwright report', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'motion-replay-'));
  try {
    symlinkSync(dependencies, join(cwd, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(cwd, 'package.json'), '{}');
    writeFileSync(join(cwd, 'playwright.config.cjs'), 'module.exports = ' + JSON.stringify({
      reporter: [['list'], [reporter]], testDir: '.', projects: [{ name: 'webkit' }, { name: 'chromium' }],
      retries: 1, workers: 1,
    }));
    const title = "opens John's [pane] $HOME (draft)?";
    writeFileSync(join(cwd, 'pane [n].spec.cjs'), [
      'const { test } = require(' + JSON.stringify(api) + ');',
      'for (const tab of ["front", "history"]) test.describe(tab, { tag: "@native" }, () => {',
      '  for (const variant of ["selected", "neighbor"]) test(' + JSON.stringify(title) +
        ' + " " + variant, { tag: "@pane" }, ({}, info) => {',
      '    console.log("executed:" + info.project.name + ":" + tab + ":" + variant);',
      '    if (info.project.name === "webkit" && tab === "front" && variant === "selected") throw Error("witness");',
      '  });',
      '});',
      'test("expected failure", () => { test.fail(); throw Error("known"); });',
    ].join('\n'));
    const first = spawnSync(process.execPath, [cli, 'test'], { cwd, encoding: 'utf8' });
    expect(first.error).toBeUndefined();
    expect(first.status, first.stdout + first.stderr).toBe(1);
    const commands = first.stdout.split('\n').filter(line => line.startsWith('Run locally: '));
    expect(commands).toHaveLength(1);
    const replay = spawnSync(bashExecutable(), [
      '--noprofile', '--norc', '-c', commands[0]!.slice('Run locally: '.length),
    ], { cwd, encoding: 'utf8' });
    expect(replay.error).toBeUndefined();
    expect(replay.status, replay.stdout + replay.stderr).toBe(1);
    expect(replay.stdout.match(/^executed:[^\r\n]+$/gm), commands[0] + '\n' + replay.stdout + replay.stderr).toEqual([
      'executed:webkit:front:selected', 'executed:webkit:front:selected',
    ]);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}, 30_000);
