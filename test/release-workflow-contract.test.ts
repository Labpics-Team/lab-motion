import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { bashExecutable } from './helpers/bash.js';
import { git, mainSha, replayBase, resolveVersion, runStep, withCheckout } from './helpers/release-resolver.js';

type Step = {
  readonly id?: string;
  readonly name: string;
  readonly uses?: string;
  readonly with?: Record<string, unknown>;
  readonly shell?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
};
type Job = {
  readonly if: string;
  readonly env: Record<string, string>;
  readonly steps: readonly Step[];
  readonly permissions: Record<string, string>;
  readonly outputs: Record<string, string>;
};
const workflow: { readonly on: Record<string, unknown>; readonly jobs: Record<string, Job> } =
  parse(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'));
const { resolve, verify, tag, publish } = workflow.jobs;
const bash = bashExecutable();

function step(job: Job, name: string) {
  const item = job.steps.find((entry) => entry.name === name);
  if (!item?.run) throw new Error(`Нет команды ${name}`);
  return { ...item, run: item.run };
}

const resolver = step(resolve, 'Resolve and validate version');
const source = step(verify, 'Verify release source');
const check = step(verify, 'Verify release identity');

describe('Release: выбор версии', () => {
  it('проверяет package.json в main и оставляет ручной запуск для восстановления', () => {
    expect(workflow.on.push).toEqual({ branches: ['main'], paths: ['package.json'] });
    expect(workflow.on.workflow_dispatch).toMatchObject({ inputs: { version: { required: false, type: 'string' } } });
    expect(resolver).toMatchObject({ shell: 'bash', env: {
      BEFORE_SHA: '${{ github.event.before }}', INPUT_VERSION: '${{ inputs.version }}',
    } });
    expect(resolve.permissions).toEqual({ contents: 'read' });
    expect(resolve.outputs.source_sha).toBe('${{ steps.resolve.outputs.source_sha }}');
    expect(verify.if).toContain("needs.resolve.outputs.source_sha != ''");
  });

  it('не ищет тег и не собирает пакет при изменении только зависимостей', () => {
    const result = resolveVersion(resolver.run, { before: '1.10.0', tag: 'network' });
    expect(result.status, result.log).toBe(0);
    expect(result.outputs).toEqual({});
  });

  it.each([
    { before: '1.9.99', after: '1.10.0' }, { before: '1.10.9', after: '1.10.10' },
    { before: '1.10.0', after: '2.0.0' }, { before: '1.9.0', tag: 'direct', tagSha: mainSha },
    {}, { tag: 'direct', tagSha: mainSha },
  ] as const)('выбирает коммит события для выпуска или восстановления: %j', (event) => {
    const result = resolveVersion(resolver.run, event);
    const version = 'after' in event ? event.after : '1.10.0';
    expect(result.status, result.log).toBe(0);
    expect(result.outputs).toMatchObject({ release_tag: `v${version}`, source_sha: mainSha, version });
  });

  it.each([
    { before: '1.10.0', after: '1.9.99' }, { before: '2.0.0' }, { before: '1.10.1' },
    { before: null }, { before: '1.9.0', after: null }, { after: null, tag: 'direct' },
    { before: '1.9.0', previousSha: '' }, { before: '1.9.0', previousSha: '0'.repeat(40) },
    { before: 'invalid' }, { before: '1.10.0-rc.1', after: '1.10.0-rc.1' }, { before: '1.9.0', after: '1.010.0' },
    { before: '1.9.0', tag: 'direct' }, { tag: 'annotated' }, { ref: 'refs/heads/topic' },
  ] as const)('останавливается при откате, недоступной версии или конфликте тега: %j', (event) => {
    const result = resolveVersion(resolver.run, event);
    expect(result.status, result.log).toBe(1);
    expect(result.outputs).toEqual({});
  });

  it.each(['api-401', 'api-403', 'api-500', 'network'] as const)('ошибка тега %s не равна отсутствию тега', (failure) => {
    const result = resolveVersion(resolver.run, { before: '1.9.0', tag: failure });
    expect(result.status, result.log).toBe(1);
    expect(result.log).toContain(`forced tag lookup failure: ${failure}`);
    expect(result.outputs).toEqual({});
  });

  it.each(['direct', 'annotated'] as const)('явная версия повторяет выпуск по тегу %s, даже если main ушёл вперёд', (kind) => {
    const result = resolveVersion(resolver.run, { input: '0.3.0', tag: kind });
    expect(result.status, result.log).toBe(0);
    expect(result.outputs).toMatchObject({ release_tag: 'v0.3.0', source_sha: replayBase });
  });
});

describe('Release: проверка исходников до упаковки', () => {
  it('проверяет историю коммита до установки и дату из CHANGELOG до упаковки', () => {
    const steps = verify.steps;
    expect(steps.find(item => item.uses?.startsWith('actions/checkout@'))?.with).toMatchObject({
      ref: '${{ needs.resolve.outputs.source_sha }}', 'fetch-depth': 0,
    });
    expect(verify.env.RELEASE_REPLAY_PROTOCOL_BASE).toBe(replayBase);
    expect(source.shell).toBe('bash');
    for (const name of ['Setup Node', 'Install dependencies']) {
      expect(steps.findIndex(item => item.name === source.name)).toBeLessThan(steps.findIndex(item => item.name === name));
    }
    expect(check.run).toBe('node scripts/check-release.mjs "$RELEASE_TAG" --validate-stored-date');
    expect(steps.findIndex(item => item.name === check.name)).toBeLessThan(steps.findIndex(item => item.id === 'pack'));
  });

  it.each(['v0.3.0', 'v0.2.0'])('проверяет реальную совместимость %s и сохранённую дату', { timeout: 15000 }, (ref) => {
    withCheckout(ref, (cwd) => {
      expect(git(['ls-remote', '--heads', 'origin'], cwd)).toBe(`${replayBase}\trefs/heads/main`);
      const sha = git(['rev-parse', 'HEAD'], cwd);
      const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
      const supported = ref === 'v0.3.0';
      for (const script of ['check:static', 'test:browser:all', 'pack:compat']) {
        expect(Object.hasOwn(pkg.scripts, script)).toBe(supported);
      }
      const result = runStep(source.run, { ...verify.env, EXPECTED_SOURCE_SHA: sha, RELEASE_TAG: ref,
        GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '1' }, cwd);
      if (!supported) {
        expect(result.status, result.log).toBe(1);
        expect(result.outputs).not.toHaveProperty('source_sha');
        return;
      }
      expect(result.status, result.log).toBe(0);
      expect(result.outputs.source_sha).toBe(replayBase);
      const valid = runStep(check.run, { RELEASE_TAG: ref }, cwd);
      expect(valid.status, valid.log).toBe(0);
      writeFileSync(join(cwd, 'CHANGELOG.md'), '## [0.3.0] — 2026-02-30\n');
      expect(runStep(check.run, { RELEASE_TAG: ref }, cwd).status).toBe(1);
    });
  });
});

function nodeProgram(name: string) {
  const program = /node --input-type=module <<'NODE'\n([\s\S]*?)\nNODE/.exec(step(publish, name).run)?.[1];
  if (!program) throw new Error(`Нет программы Node: ${name}`);
  return program;
}

const candidate = nodeProgram('Publish or reconcile verified tarball through npm OIDC');
function registry({ existing = false, before = '1.9.0', latest = '1.10.0', readyAt = 0, corrupt = false, lostReply = false }) {
  const cwd = mkdtempSync(join(tmpdir(), 'labmotion-registry-'));
  const bytes = Buffer.from('verified candidate');
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  // Настоящая программа из workflow, но часы виртуальны, а сети и npm у дочернего процесса нет.
  const preload = `
import commands from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers/promises';
let elapsed = 0, visible = ${existing};
timers.setTimeout = async ms => { elapsed += ms; };
commands.execFileSync = (cmd, args) => {
  console.log('exec=' + JSON.stringify([cmd, ...args]));
  visible = true;
  if (${lostReply}) throw new Error('connection closed');
};
syncBuiltinESMExports();
globalThis.fetch = async url => {
  const path = decodeURIComponent(new URL(url).pathname);
  if (path === '/@labpics/motion') return Response.json({'dist-tags': {latest: visible ? '${latest}' : '${before}'}});
  if (path !== '/@labpics/motion/1.10.0') throw new Error(url);
  if (!visible) return new Response(null, { status: 404 });
  const attestations = elapsed >= ${readyAt} ? {
    url: 'https://registry.npmjs.org/attestations', provenance: {predicateType: 'https://slsa.dev/provenance/v1'},
  } : undefined;
  return Response.json({ dist: { integrity: '${corrupt ? 'wrong' : integrity}', attestations } });
};`;
  try {
    writeFileSync(join(cwd, 'candidate.tgz'), bytes);
    const result = spawnSync(process.execPath, ['--input-type=module', '--import', `data:text/javascript,${encodeURIComponent(preload)}`], {
      cwd, input: candidate, encoding: 'utf8', timeout: 5000,
      env: { PATH: '', TARBALL: 'candidate.tgz', EXPECTED_PACKAGE_IDENTITY: '@labpics/motion@1.10.0' },
    });
    if (result.error) throw result.error;
    const commands = result.stdout.split(/\r?\n/).filter(line => line.startsWith('exec=')).map(line => JSON.parse(line.slice(5)));
    return { status: result.status, commands, log: result.stderr };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe('Release: тег и публикация', () => {
  it('фиксирует проверенный коммит до подтверждения npm и разделяет права Git и OIDC', () => {
    expect(tag).toMatchObject({ needs: ['resolve', 'verify'], env: { EXPECTED_SOURCE_SHA: '${{ needs.verify.outputs.source_sha }}' } });
    expect(tag.if).toContain("needs.resolve.result == 'success' && needs.verify.result == 'success'");
    expect(tag.permissions).toEqual({ contents: 'write' });
    expect(publish).toMatchObject({ needs: ['resolve', 'verify', 'tag'], environment: 'npm', 'runs-on': 'ubuntu-latest',
      concurrency: { group: 'release-labpics-motion', 'cancel-in-progress': false },
      permissions: { contents: 'read', 'id-token': 'write' } });
    expect(publish.if).toContain("needs.tag.result == 'success'");
    expect(publish.steps.some(item => item.uses?.startsWith('actions/checkout@'))).toBe(false);
    expect(publish.steps.find(item => item.uses?.startsWith('actions/setup-node@'))?.with?.['node-version']).toBe('24');
    expect(JSON.stringify(publish)).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|npm[_-]?token|secrets\.|_authToken|process\.env\.[A-Z_]*NPM_TOKEN/i);
  });

  it('останавливает публикацию, если GitHub не вернул созданный тег', () => {
    const locked = step(publish, 'Verify locked release tag binding');
    const result = runStep(`gh() { return 0; }\n${locked.run}`, {
      GITHUB_REPOSITORY: 'Labpics-Team/lab-motion', RELEASE_TAG: 'v1.10.0', EXPECTED_SOURCE_SHA: mainSha,
    });
    expect(result.status, result.log).toBe(1);
  });

  it.each(['11.5.0', '11.5.1'])('проверяет поддержку OIDC в npm %s', (version) => {
    const preload = `import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module';
      cp.execFileSync = () => '${version}'; syncBuiltinESMExports();`;
    const result = spawnSync(process.execPath, ['--input-type=module', '--import', `data:text/javascript,${encodeURIComponent(preload)}`], {
      input: nodeProgram('Verify npm supports trusted publishing'), encoding: 'utf8', env: { PATH: '' }, timeout: 5000,
    });
    expect(result.status, result.stderr).toBe(version === '11.5.0' ? 1 : 0);
  });

  it.each([
    [{ readyAt: 132_000 }, 0, true], [{ readyAt: 132_000, lostReply: true, latest: '1.11.0' }, 0, true],
    [{ existing: true, readyAt: 132_000 }, 0, false], [{ existing: true, latest: '1.11.0' }, 0, false],
    [{ existing: true, latest: '1.9.9' }, 1, false], [{ existing: true, corrupt: true }, 1, false],
    [{ before: '1.10.0' }, 1, false], [{ before: '2.0.0' }, 1, false],
    [{ corrupt: true }, 1, true], [{ latest: '1.9.9' }, 1, true],
    [{ readyAt: Infinity }, 1, true], [{ existing: true, readyAt: Infinity }, 1, false],
  ] as const)('сверяет байты, provenance и latest без повторной публикации: %j', (scenario, status, writes) => {
    const result = registry(scenario);
    expect(result.status, result.log).toBe(status);
    expect(result.commands).toEqual(writes ? [['npm', 'publish', 'candidate.tgz', '--registry=https://registry.npmjs.org',
      '--tag', 'latest', '--access', 'public', '--provenance', '--ignore-scripts']] : []);
  });

  it('проверяет синтаксис всех shell-команд и встроенных программ Node', { timeout: 15000 }, () => {
    for (const item of Object.values(workflow.jobs).flatMap(job => job.steps)) {
      if (!item.run) continue;
      const shell = spawnSync(bash, ['--noprofile', '--norc', '-n'], { input: item.run, encoding: 'utf8', timeout: 5000 });
      expect(shell.status, `${item.name}: ${shell.stderr}`).toBe(0);
      for (const match of item.run.matchAll(/node --input-type=module <<'NODE'\n([\s\S]*?)\nNODE/g)) {
        const syntax = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: match[1], encoding: 'utf8', timeout: 2000 });
        expect(syntax.status, `${item.name}: ${syntax.stderr}`).toBe(0);
      }
    }
  });
});
