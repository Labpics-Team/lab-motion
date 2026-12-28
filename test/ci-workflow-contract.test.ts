import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMap, isScalar, isSeq, parse, parseDocument, stringify } from 'yaml';
import { createVitest, type CliOptions } from 'vitest/node';
import { bashExecutable } from './helpers/bash.js';

type Step = {
  uses?: string;
  with?: Record<string, unknown>;
  name?: string;
  id?: string;
  run?: string;
  if?: string | boolean;
  shell?: string;
  env?: Record<string, string>;
  'working-directory'?: string;
  'continue-on-error'?: boolean;
};
type BrowserShard = { browser: string; shard: number; shards: number };
type Job = {
  name?: string;
  'runs-on'?: string;
  'timeout-minutes'?: number;
  if?: string | boolean;
  needs?: string[];
  uses?: string;
  with?: Record<string, unknown>;
  permissions?: Record<string, string>;
  defaults?: unknown;
  container?: { image: string; options: string };
  'continue-on-error'?: boolean;
  steps?: Step[];
  strategy?: {
    'fail-fast': boolean;
    'max-parallel'?: number;
    matrix: { node?: string[]; include?: BrowserShard[] };
  };
};
type Workflow = {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  defaults?: unknown;
  jobs: Record<string, Job>;
};

const playwrightPackage = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const playwrightVersion = playwrightPackage.devDependencies['@playwright/test'] as string;
const nodeFloor = String(playwrightPackage.engines.node).replace(/^>=/, '').split('.');
while (nodeFloor.length < 3) nodeFloor.push('0');
const minimumNode = nodeFloor.join('.');

const directory = fileURLToPath(new URL('../.github/workflows/', import.meta.url));
const sourceFiles = new Map(readdirSync(directory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => [name, readFileSync(join(directory, name), 'utf8')]));
const sources = () => new Map(sourceFiles);
const packageWorkflowFile = 'npm-package.yml';
const packageWorkflow = (files = sourceFiles) => parse(files.get(packageWorkflowFile)!) as Workflow;
const candidateEvents = new Set(['pull_request', 'pull_request_target', 'merge_group']);
const events = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value;
  if (value !== null && typeof value === 'object') return Object.keys(value);
  throw new Error('Некорректные события workflow');
};
const bash = bashExecutable();
// Windows alias python3 может вести в Store; shell-проверки используют установленный Python.
const pythonPath = process.platform === 'win32'
  ? spawnSync('python', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim() : '';
const pythonSetup = process.platform === 'win32'
  ? `python3() { '${pythonPath.replaceAll('\\', '/').replaceAll("'", "'\\''")}' "$@"; }\nexport -f python3\n` : '';
// Закрепление внешних actions проверяется правилом, а не значениями: SHA и версию меняет
// Dependabot, поэтому контракт требует полный SHA разрешённого репозитория, а не конкретный.
const allowedActions = new Set([
  'actions/checkout', 'actions/setup-node', 'actions/setup-java', 'actions/upload-artifact', 'actions/download-artifact',
]);
const externalAction = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([0-9a-f]{40})$/;
const localWorkflow = /^\.\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;

describe('Compose release boundaries', () => {
  it('runs repository builds without write credentials', () => {
    for (const name of ['native-compose.yml', 'release-compose.yml']) {
      const workflow = parse(sourceFiles.get(name)!) as Workflow;
      for (const job of Object.values(workflow.jobs)) {
        if (!(job.steps ?? []).some(step => /gradlew|node native\/compose\//.test(step.run ?? ''))) continue;
        expect((job.permissions ?? workflow.permissions)?.contents).toBe('read');
        for (const checkout of job.steps!.filter(step => step.uses?.startsWith('actions/checkout@'))) {
          expect(checkout.with?.['persist-credentials']).toBe(false);
        }
      }
    }
  });

  it.each(['relevant', 'irrelevant', 'large', 'renamed', 'unknown', 'release', 'failed', 'replacement', 'target-only', 'merge-resolution', 'npm-workflow', 'mixed-npm-workflow', 'shared-workflow'])(
    'selects actual checked inputs without hiding read failure: %s', scenario => {
      const workflow = parse(sourceFiles.get('native-compose.yml')!) as Workflow;
      const step = workflow.jobs.inputs!.steps!.find(item => item.id === 'changed')!;
      const transition = workflow.jobs.inputs!.steps!.find(item => item.id === 'transition')!;
      expect(transition.if).toBe('${{ !inputs.release_artifacts }}');
      expect(step.env).toMatchObject({ AVAILABLE: '${{ steps.transition.outputs.available }}' });
      const temporary = mkdtempSync(join(tmpdir(), 'motion-compose-inputs-'));
      const checkout = join(temporary, 'source');
      const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
      mkdirSync(checkout);
      const gitInput = (input: string, ...args: string[]) => {
        const result = spawnSync('git', ['-C', checkout, ...args], { env: cleanEnv, encoding: 'utf8', input });
        expect(result.status, result.stderr).toBe(0);
        return result.stdout.trim();
      };
      const git = (...args: string[]) => gitInput('', ...args);
      const write = (path: string, content: string | Buffer) => {
        mkdirSync(resolve(checkout, path, '..'), { recursive: true });
        writeFileSync(join(checkout, path), content);
      };
      const commit = () => { git('add', '-A'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
      try {
        git('init', '-q', '-b', 'main');
        git('config', 'user.name', 'Fixture');
        git('config', 'user.email', 'fixture@example.invalid');
        git('config', 'commit.gpgsign', 'false');
        git('config', 'core.autocrlf', 'false');
        write('README.md', 'base');
        write('native/compose/base.kt', 'original');
        if (scenario !== 'release') {
          write('.github/scripts/source_transition.py', readFileSync(new URL('../.github/scripts/source_transition.py', import.meta.url)));
          write('.github/scripts/native_compose_inputs.py', readFileSync(new URL('../.github/scripts/native_compose_inputs.py', import.meta.url)));
        }
        const base = commit();
        git('checkout', '-qb', 'author');
        if (scenario === 'renamed') {
          mkdirSync(join(checkout, 'docs'));
          git('mv', 'native/compose/base.kt', 'docs/moved.md');
        } else if (['npm-workflow', 'mixed-npm-workflow', 'shared-workflow'].includes(scenario)) {
          const name = scenario === 'shared-workflow' ? 'ci.yml' : packageWorkflowFile;
          write('.github/workflows/' + name, sourceFiles.get(name)! + '\n# updated\n');
          if (scenario === 'mixed-npm-workflow') write('native/compose/new.kt', 'author');
        } else if (['irrelevant', 'target-only', 'merge-resolution', 'release'].includes(scenario)) {
          write('README.md', 'author');
        } else {
          write('native/compose/new.kt', 'author');
          if (scenario === 'large') {
            // Проверяем diff деревьев. В индексе остаются все 2000 путей, но checkout и
            // merge не создают заново тысячи одинаковых файлов на диске (#304).
            git('sparse-checkout', 'set', '--no-cone', '/*', '!/docs/');
            const blob = gitInput('docs', 'hash-object', '-w', '--stdin');
            const entries = Array.from({ length: 2000 }, (_, i) => `100644 ${blob}\tdocs/file-${i}.md\n`);
            gitInput(entries.join(''), 'update-index', '--index-info');
          }
        }
        const author = commit();
        git('checkout', '-q', 'main');
        if (['target-only', 'merge-resolution'].includes(scenario)) write('native/compose/base.kt', 'target');
        else write('target.txt', 'target');
        const target = commit();
        git('merge', '--no-ff', '--no-commit', author);
        if (scenario === 'merge-resolution') write('native/compose/base.kt', 'original');
        let head = commit();
        if (scenario === 'large') {
          const paths = git('diff', '--name-only', target, head).split(/\r?\n/);
          expect(paths).toHaveLength(2001);
          expect(paths.at(-1)).toBe('native/compose/new.kt');
        }
        if (scenario === 'failed') {
          const tree = gitInput('040000 tree ' + 'f'.repeat(40) + '\tmissing\n', 'mktree', '--missing');
          head = git('commit-tree', tree, '-p', target, '-p', author, '-m', 'unavailable tree');
          git('update-ref', 'HEAD', head);
        }
        if (scenario === 'replacement') git('replace', head, target);
        const event = join(temporary, 'event.json'), output = join(temporary, 'output');
        writeFileSync(event, JSON.stringify({
          number: 42, repository: { full_name: 'example/motion' },
          pull_request: { head: { sha: author }, base: { sha: base, repo: { full_name: 'example/motion' } } },
        }));
        writeFileSync(output, '');
        const env = {
          ...cleanEnv, GITHUB_EVENT_PATH: event, GITHUB_EVENT_NAME: 'pull_request',
          GITHUB_REPOSITORY: 'example/motion', GITHUB_REF: 'refs/pull/42/merge',
          GITHUB_SHA: scenario === 'unknown' ? base : head, GITHUB_WORKSPACE: checkout,
          RUNNER_TEMP: temporary.replaceAll('\\', '/'), GITHUB_OUTPUT: output.replaceAll('\\', '/'),
        };
        let available = '';
        if (scenario !== 'release') {
          const resolved = spawnSync(bash, ['-e', '-c', pythonSetup + transition.run], { cwd: checkout, encoding: 'utf8', env });
          expect(resolved.status, resolved.stderr).toBe(0);
          available = Object.fromEntries(readFileSync(output, 'utf8').trim().split(/\r?\n/).map(line => line.split('='))).available ?? '';
          expect(available).toBe(scenario === 'unknown' ? 'false' : 'true');
          writeFileSync(output, '');
        }
        const result = spawnSync(bash, ['-e', '-c', pythonSetup + step.run], {
          cwd: checkout, encoding: 'utf8', env: { ...env, AVAILABLE: available, RELEASE: String(scenario === 'release') },
        });
        if (scenario === 'failed') {
          expect(result.status).not.toBe(0);
          expect(readFileSync(output, 'utf8')).toBe('');
        } else {
          expect(result.status, result.stderr).toBe(0);
          expect(readFileSync(output, 'utf8').trim()).toBe('value=' + !['irrelevant', 'target-only', 'npm-workflow'].includes(scenario));
        }
        expect(readdirSync(temporary).filter(name => name.startsWith('compose-paths.'))).toEqual([]);
      } finally { rmSync(temporary, { recursive: true, force: true }); }
    },
  );
});

function unpin(uses: string): string {
  const match = externalAction.exec(uses);
  if (!match || !allowedActions.has(match[1]!)) {
    throw new Error(`Action должен быть закреплён полным SHA разрешённого репозитория: ${uses}`);
  }
  return `${match[1]}@<sha>`;
}

type Reference = { where: string; ref: string };

// Разбираем ссылки из YAML, чтобы строки в многострочных значениях не считались actions.
function references(name: string, source: string): Reference[] {
  const document = parseDocument(source);
  expect(document.errors, `${name}: workflow не разбирается`).toEqual([]);
  const found: Reference[] = [];
  const take = (owner: unknown, where: string) => {
    if (!isMap(owner)) return;
    const node = owner.get('uses', true);
    if (node === undefined) return;
    if (!isScalar(node) || typeof node.value !== 'string') throw new Error(`${where}: uses должен быть строкой`);
    found.push({ where, ref: node.value });
  };
  const jobs = document.get('jobs', true);
  if (!isMap(jobs)) return found;
  for (const pair of jobs.items) {
    const where = `${name}: ${isScalar(pair.key) ? String(pair.key.value) : '?'}`;
    take(pair.value, where);
    const steps = isMap(pair.value) ? pair.value.get('steps', true) : undefined;
    if (isSeq(steps)) steps.items.forEach((step, index) => take(step, `${where}.steps[${index}]`));
  }
  return found;
}

// Каждый внешний action закреплён полным SHA разрешённого репозитория, включая jobs без
// ожидаемого списка (docs.yml, release.yml): reusable workflow допускается только локальный.
function assertPinned(files: Map<string, string>) {
  for (const [name, source] of files) {
    for (const { where, ref } of references(name, source)) {
      if (ref.startsWith('./')) expect(ref, `${where}: reusable workflow только из этого репозитория`).toMatch(localWorkflow);
      else unpin(ref);
    }
  }
}


function runStep(job: Job, pattern: RegExp): Step {
  const found = (job.steps ?? []).filter(item => item.run && pattern.test(item.run));
  expect(found, `Ожидался один executable шаг: ${pattern}`).toHaveLength(1);
  return found[0]!;
}

function admitted(job: Job, item?: Step) {
  for (const value of [job, ...(item ? [item] : [])]) {
    expect(value.if).toBeUndefined();
    expect(value['continue-on-error']).toBeUndefined();
    expect((value as Job).defaults).toBeUndefined();
  }
  if (item) {
    expect(item['working-directory']).toBeUndefined();
    expect([undefined, 'bash']).toContain(item.shell);
  }
}

// Одна публичная команда — один executable шаг; текст heredoc и недостижимая ветка им не являются.
const executableLines = (item: Step) => item.run!.trim().split('\n')
  .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
function command(job: Job, line: string) {
  const found = (job.steps ?? []).filter(item => item.run && executableLines(item).join('\n') === line);
  expect(found, `Ожидался один executable шаг: ${line}`).toHaveLength(1);
  admitted(job, found[0]);
  if (line !== 'pnpm install --frozen-lockfile') {
    before(job, command(job, 'pnpm install --frozen-lockfile'), found[0]!);
    runtime(job, found[0]!);
  }
  return found[0]!;
}

function before(job: Job, first: Step, second: Step) {
  expect(job.steps!.indexOf(first)).toBeLessThan(job.steps!.indexOf(second));
}

// Читаются поля наблюдаемого argv, а не shell-текст. Pflag slice-флаги дополняются,
// scalar-флаги заменяются последним значением; оба способа записи поля равноправны.
function optionValues(args: string[], ...names: string[]): string[] {
  const values: string[] = [];
  for (const [index, arg] of args.entries()) {
    for (const name of names) {
      if (arg === name) values.push(args[index + 1]!);
      else if (arg.startsWith(name + '=')) values.push(arg.slice(name.length + 1));
      else if (/^-[^-]$/.test(name) && arg.startsWith(name)) values.push(arg.slice(name.length));
    }
  }
  return values;
}
const sliceOption = (args: string[], name: string) => optionValues(args, name).flatMap(value => value.split(',')).filter(Boolean);
const scalarOption = (args: string[], name: string) => optionValues(args, name).at(-1);
function booleanOption(args: string[], name: string): boolean {
  return args.filter(arg => arg === name || arg.startsWith(name + '=')).at(-1) === name
    || args.filter(arg => arg === name || arg.startsWith(name + '=')).at(-1) === name + '=true';
}
function toolCalls(path: string): string[][] {
  return readFileSync(path, 'utf8').split('\0\0').filter(Boolean).map(call => call.split('\0'));
}
function assertArchiveLineage(temp: string, expectedDigest?: string, extracted = true) {
  const downloads = toolCalls(join(temp, 'download.args'));
  const extracts = toolCalls(join(temp, 'extract.args'));
  expect(downloads).toHaveLength(1);
  expect(extracts).toHaveLength(extracted ? 1 : 0);
  const output = optionValues(downloads[0]!, '--output', '-o');
  expect(output).toHaveLength(1);
  const check = /^([a-f0-9]{64})\s+(.+)$/.exec(readFileSync(join(temp, 'checksum.input'), 'utf8').trim());
  expect(check, 'Checksum должен читать скачанный архив').not.toBeNull();
  if (expectedDigest) expect(check![1]).toBe(expectedDigest);
  const checks = toolCalls(join(temp, 'checksum.args'));
  expect(checks).toHaveLength(1);
  expect(checks[0]!.some(arg => arg === '--check' || /^-[^-]*c/.test(arg))).toBe(true);
  expect(checks[0]).toContain('-');
  expect(resolve(check![2]!)).toBe(resolve(output[0]!));
  if (!extracted) return;
  let archive: string | undefined;
  for (const [index, arg] of extracts[0]!.entries()) {
    if (arg === '--file') archive = extracts[0]![index + 1];
    else if (arg.startsWith('--file=')) archive = arg.slice('--file='.length);
    const shortFile = /^-([^-]*?)f(.*)$/.exec(arg);
    if (shortFile) archive = shortFile[2] || extracts[0]![index + 1];
  }
  expect(archive).toBeDefined();
  expect(resolve(archive!)).toBe(resolve(output[0]!));
}

// Эти seams наблюдают внешние команды; выбор файла, pipeline и распространение отказа
// исполняет настоящий Bash из workflow. NUL сохраняет границы argv, включая пробелы.
const archiveTrace = `
curl() { printf '%s\\0' "$@" >> "$RUNNER_TEMP/download.args"; printf '\\0' >> "$RUNNER_TEMP/download.args"; }
sha256sum() { printf '%s\\0' "$@" >> "$RUNNER_TEMP/checksum.args"; printf '\\0' >> "$RUNNER_TEMP/checksum.args"; cat > "$RUNNER_TEMP/checksum.input"; return "$CHECKSUM_STATUS"; }
tar() {
  printf '%s\\0' "$@" >> "$RUNNER_TEMP/extract.args"; printf '\\0' >> "$RUNNER_TEMP/extract.args"
  TEST_TOOL_DIRECTORY=
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -C|--directory) shift; TEST_TOOL_DIRECTORY="$1" ;;
      -C*) TEST_TOOL_DIRECTORY="\${1:2}" ;;
      --directory=*) TEST_TOOL_DIRECTORY="\${1#--directory=}" ;;
    esac
    shift
  done
  [[ -d "$TEST_TOOL_DIRECTORY" ]]
  install_test_tool
}
`;
function archiveStep(temp: string, script: string) {
  for (const name of ['download.args', 'extract.args', 'checksum.args', 'checksum.input']) writeFileSync(join(temp, name), '');
  // Как у Actions, передаём Bash файл: длинная команда в argv тормозит каждый fork Git Bash.
  const file = join(temp, 'step.sh');
  writeFileSync(file, archiveTrace + script);
  return ['--noprofile', '--norc', '-e', '-o', 'pipefail', file];
}

function assertActionlintStep(item: Step, checksumStatus = 0, toolStatus = 0) {
  const temp = mkdtempSync(join(tmpdir(), 'motion-ci-actionlint-'));
  try {
    const actual = spawnSync(bash, archiveStep(temp,
      `install_test_tool() { printf '#!/bin/sh\\nexit ${toolStatus}\\n' > "$TEST_TOOL_DIRECTORY/actionlint"; chmod +x "$TEST_TOOL_DIRECTORY/actionlint"; }\n${item.run}`), {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, ...item.env, RUNNER_TEMP: temp.replaceAll('\\', '/'), CHECKSUM_STATUS: String(checksumStatus), MSYS2_ARG_CONV_EXCL: '*' },
    });
    expect(actual.error).toBeUndefined();
    expect(actual.status, actual.stderr).toBe(checksumStatus || toolStatus);
    assertArchiveLineage(temp, item.env!.ACTIONLINT_ARCHIVE_SHA256, checksumStatus === 0);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function assertSecurityStep(item: Step, code = 0, checksumStatus = 0) {
  const temp = mkdtempSync(join(tmpdir(), 'motion-ci-security-'));
  const trace = join(temp, 'calls.jsonl');
  const scanner = join(temp, 'trivy.sh');
  writeFileSync(trace, '');
  // Настоящий Python seed/verify остаётся в shell-пути. Seams заменяют только внешние tools.
  writeFileSync(scanner, `#!/usr/bin/env bash\npython3 - "$@" <<'PY'\nimport json, os, sys\nfrom pathlib import Path\nargs = sys.argv[1:]\nwith open(os.environ['SCANNER_TRACE'], 'a') as out:\n    out.write(json.dumps({'args': args, 'env': [key for key in os.environ if key.startswith('TRIVY_')]}) + '\\n')\nif any(arg == '--format' or arg.startswith('--format=') for arg in args):\n    print(json.dumps({'Results': [{'Target': probe.as_posix(), 'Secrets': [{'RuleID': 'aws-access-key-id'}]} for probe in Path('examples').glob('ci-trivy-canary.*/credentials.txt')]}))\n    sys.exit(1)\nsys.exit(${code})\nPY\n`, { mode: 0o755 });
  try {
    const actual = spawnSync(bash, archiveStep(temp,
      `${pythonSetup}install_test_tool() { cp "$SCANNER_STUB" "$TEST_TOOL_DIRECTORY/trivy"; chmod +x "$TEST_TOOL_DIRECTORY/trivy"; }\n${item.run}`), {
      cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 5000,
      env: { ...process.env, RUNNER_TEMP: temp.replaceAll('\\', '/'), SCANNER_TRACE: trace.replaceAll('\\', '/'),
        SCANNER_STUB: scanner.replaceAll('\\', '/'), CHECKSUM_STATUS: String(checksumStatus), TRIVY_SKIP_DIRS: 'examples', MSYS2_ARG_CONV_EXCL: '*' },
    });
    expect(actual.error).toBeUndefined();
    expect(actual.status, actual.stderr).toBe(checksumStatus || code);
    assertArchiveLineage(temp, undefined, checksumStatus === 0);
    const lines = readFileSync(trace, 'utf8').trim();
    const calls = lines ? lines.split('\n').map(line => JSON.parse(line) as { args: string[]; env: string[] }) : [];
    expect(calls).toHaveLength(checksumStatus ? 0 : code ? 1 : 4);
    for (const call of calls) {
      expect(call.env).toEqual([]);
      expect(call.args[0]).toBe('fs');
      expect(call.args.at(-1)).toBe('.');
      expect(scalarOption(call.args, '--config')).toBe('/dev/null');
      expect(scalarOption(call.args, '--exit-code')).toBe('1');
      expect(sliceOption(call.args, '--skip-dirs')).toEqual([]);
      expect(sliceOption(call.args, '--skip-files')).toEqual([]);
    }
    if (checksumStatus) return;
    const severities = (args: string[]) => optionValues(args, '--severity').length
      ? sliceOption(args, '--severity') : ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
    expect(sliceOption(calls[0]!.args, '--scanners')).toEqual(expect.arrayContaining(['vuln', 'misconfig']));
    expect(severities(calls[0]!.args)).toEqual(expect.arrayContaining(['UNKNOWN', 'HIGH', 'CRITICAL']));
    expect(booleanOption(calls[0]!.args, '--include-dev-deps')).toBe(true);
    expect(booleanOption(calls[0]!.args, '--ignore-unfixed')).toBe(false);
    expect(scalarOption(calls[0]!.args, '--ignorefile')).toBe(
      readdirSync(fileURLToPath(new URL('../', import.meta.url))).includes('.trivyignore.yaml') ? '.trivyignore.yaml' : '/dev/null');
    if (!code) {
      expect(sliceOption(calls[1]!.args, '--scanners')).toContain('vuln');
      expect(severities(calls[1]!.args)).toEqual(expect.arrayContaining(['UNKNOWN', 'HIGH', 'CRITICAL']));
      expect(booleanOption(calls[1]!.args, '--include-dev-deps')).toBe(true);
      expect(booleanOption(calls[1]!.args, '--ignore-unfixed')).toBe(true);
      for (const index of [1, 2, 3]) expect(scalarOption(calls[index]!.args, '--ignorefile')).toBe('/dev/null');
      for (const index of [2, 3]) {
        expect(sliceOption(calls[index]!.args, '--scanners')).toContain('secret');
        expect(severities(calls[index]!.args)).toEqual(expect.arrayContaining(['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']));
        const config = parse(readFileSync(scalarOption(calls[index]!.args, '--secret-config')!, 'utf8'));
        expect(config['disable-allow-rules']).toEqual(expect.arrayContaining(['tests', 'examples', 'markdown']));
      }
      expect(scalarOption(calls[3]!.args, '--format')).toBe('json');
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function assertPackConsumer(item: Step, floor: boolean, count: number, code = 0, version = minimumNode) {
  const temp = mkdtempSync(join(tmpdir(), 'motion-ci-consumer-'));
  const trace = join(temp, 'node.args');
  mkdirSync(join(temp, 'node-floor-artifact'));
  for (let index = 0; index < count; index++) writeFileSync(join(temp, 'node-floor-artifact', `${index}.tgz`), 'package seam');
  writeFileSync(trace, '');
  try {
    const actual = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c',
      `node() { printf '%s\\0' "$@" >> "$NODE_TRACE"; printf '\\0' >> "$NODE_TRACE"; if [[ "$1" == --version ]]; then printf 'v%s\\n' "$NODE_VERSION"; else return "$SMOKE_STATUS"; fi; }\n${item.run}`], {
      cwd: temp, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, NODE_TRACE: trace.replaceAll('\\', '/'), NODE_VERSION: version, SMOKE_STATUS: String(code) },
    });
    expect(actual.error).toBeUndefined();
    const wrongFloor = floor && version !== minimumNode;
    expect(actual.status, actual.stderr).toBe(wrongFloor || count !== 1 ? 1 : code);
    const expected = floor ? [['--version']] : [];
    if (!wrongFloor && count === 1) {
      const archive = 'node-floor-artifact/0.tgz';
      if (!floor) expected.push(['scripts/pack-compat.mjs', archive]);
      if (floor || code === 0) expected.push(['scripts/pack-smoke.mjs', archive]);
    }
    expect(toolCalls(trace)).toEqual(expected);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function runtime(job: Job, consumer: Step, version?: string) {
  const prior = job.steps!.slice(0, job.steps!.indexOf(consumer));
  const setup = prior.findLast(item => item.uses?.startsWith('actions/setup-node@'));
  expect(setup, 'Runtime должен быть настроен до потребителя').toBeDefined();
  admitted(job, setup);
  const actual = String(setup!.with?.['node-version']);
  if (version) expect(actual).toBe(version);
  else expect(Number(actual.split('.')[0])).toBeGreaterThanOrEqual(Number(nodeFloor[0]));
}

function preparation(job: Job) {
  const install = command(job, 'pnpm install --frozen-lockfile');
  const checkout = job.steps!.find(item => item.uses?.startsWith('actions/checkout@'));
  expect(checkout).toBeDefined();
  admitted(job, checkout);
  expect(checkout!.with?.['persist-credentials']).toBe(false);
  expect(checkout!.with?.ref).toBeUndefined();
  before(job, checkout!, install);
  runtime(job, install);
  const activate = runStep(job, /(?:^|\n)\s*corepack install\s*(?:\n|$)/);
  admitted(job, activate);
  expect(executableLines(activate)).toEqual(['corepack enable', 'corepack install']);
  before(job, activate, install);
  runtime(job, activate);
  return install;
}

// Полнота не зависит от нынешнего количества долей и их порядка.
function assertShards(parts: BrowserShard[]) {
  for (const browser of ['chromium', 'firefox', 'webkit']) {
    const selected = parts.filter(part => part.browser === browser);
    expect(selected.length, browser).toBeGreaterThan(0);
    const total = selected[0]!.shards;
    expect(Number.isSafeInteger(total) && total > 0, browser).toBe(true);
    expect(selected.every(part => part.shards === total), browser).toBe(true);
    expect(selected.length, browser).toBe(total);
    expect(new Set(selected.map(part => part.shard)).size, browser).toBe(total);
    expect(selected.every(part => Number.isSafeInteger(part.shard) && part.shard >= 1 && part.shard <= total), browser).toBe(true);
  }
  expect(parts.every(part => ['chromium', 'firefox', 'webkit'].includes(part.browser))).toBe(true);
}

function assertNativeGraph(files: Map<string, string>, playwrightRelease = playwrightVersion) {
  assertPinned(files);
  const workflows = new Map([...files].map(([name, source]) => [name, parse(source) as Workflow]));
  expect([...workflows].filter(([, w]) => events(w.on).some(event => candidateEvents.has(event)))
    .map(([name]) => name)).toEqual(['ci.yml']);
  const ci = workflows.get('ci.yml')!;
  expect(ci.on.pull_request).toBeNull();
  expect(ci.on.merge_group).toBeNull();
  expect(ci.on.workflow_call).toBeNull();
  expect(ci.on.push).toBeUndefined();
  const main = workflows.get('main.yml')!;
  expect(main.on.push).toEqual({ branches: ['main'] });
  expect(main.jobs.verify?.uses).toBe('./.github/workflows/ci.yml');
  for (const name of ['ci.yml', 'browser.yml', 'docs.yml', packageWorkflowFile]) {
    const workflow = workflows.get(name)!;
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.defaults).toBeUndefined();
    for (const job of Object.values(workflow.jobs)) {
      expect(job['continue-on-error']).toBeUndefined();
      expect(job.defaults).toBeUndefined();
    }
  }
  expect(ci.jobs.verify!.uses).toBe('./.github/workflows/' + packageWorkflowFile);
  admitted(ci.jobs.verify!);
  const npm = packageWorkflow(files);
  expect(npm.on).toEqual({ workflow_call: null });
  const verify = npm.jobs.verify!;
  const tests = ci.jobs.tests!;
  expect(ci.jobs.mutation!.if).toBe("${{ github.event_name == 'merge_group' || github.event_name == 'workflow_dispatch' }}");
  // Условия допуска проверены выше; подготовка и сама кампания без пропусков.
  const mutation = { ...ci.jobs.mutation!, if: undefined };
  for (const job of [verify, tests, mutation]) preparation(job);
  const build = command(verify, 'pnpm build');
  runtime(verify, build);
  before(verify, command(verify, 'pnpm check:static'), build);
  command(verify, 'node scripts/check-docs-drift.mjs');
  const release = runStep(verify, /node scripts\/check-release\.mjs /);
  admitted(verify, release);
  before(verify, command(verify, 'pnpm install --frozen-lockfile'), release);
  const actionlint = runStep(verify, /\/actionlint"/);
  admitted(verify, actionlint);
  expect(actionlint.env?.ACTIONLINT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  expect(actionlint.env?.ACTIONLINT_ARCHIVE_SHA256).toMatch(/^[a-f0-9]{64}$/);
  if (playwrightPackage.scripts['typecheck:native']) command(verify, 'pnpm typecheck:native');
  expect(playwrightPackage.scripts['check:static']).toMatch(/(?:^| && )pnpm typecheck:browser(?: && |$)/);
  for (const line of ['pnpm size', 'pnpm acceptance:compiler']) {
    before(verify, build, command(verify, line));
  }
  const consumers = verify.steps!.filter(item => item.run?.includes('node scripts/pack-smoke.mjs'));
  expect(consumers).toHaveLength(2);
  const pack = runStep(verify, /pnpm pack --pack-destination /);
  admitted(verify, pack);
  expect(executableLines(pack)).toEqual(['mkdir node-floor-artifact', 'pnpm pack --pack-destination node-floor-artifact']);
  before(verify, build, pack);
  for (const item of consumers) {
    admitted(verify, item);
    before(verify, pack, item);
  }
  runtime(verify, consumers[0]!);
  runtime(verify, consumers[1]!, minimumNode);
  const vitest = runStep(tests, /(?:^|\n)pnpm (?:exec )?vitest run(?: 2>&1 \| tee [\w./-]+)?(?:\n|$)/);
  admitted(tests, vitest);
  before(tests, command(tests, 'pnpm build'), vitest);
  command(mutation, 'pnpm exec stryker run stryker.driver.config.mjs');
  const security = ci.jobs.security!;
  const scan = runStep(security, /python3 test\/ci-trivy-canary\.py verify /);
  admitted(security, scan);
  const callers = Object.values(ci.jobs).filter(job => job.uses?.match(/\/(browser|docs)\.yml$/));
  expect(callers.map(job => job.uses).sort()).toEqual(['./.github/workflows/browser.yml', './.github/workflows/docs.yml']);
  for (const caller of callers) admitted(caller);
  const browser = workflows.get('browser.yml')!;
  expect(browser.on).toEqual({ workflow_call: null });
  const conformance = browser.jobs.conformance!;
  preparation(conformance);
  // Playwright's Docker driver keeps its browser revisions across patch releases.
  const browserLine = /^(\d+\.\d+)\.\d+$/.exec(playwrightRelease)?.[1];
  expect(browserLine, 'Use an exact Playwright release').toBeDefined();
  const image = /^mcr\.microsoft\.com\/playwright:v(\d+\.\d+)\.\d+-noble@sha256:[a-f0-9]{64}$/.exec(conformance.container!.image);
  expect(image?.[1], `Playwright ${playwrightRelease} requires a digest-pinned v${browserLine}.x-noble image`).toBe(browserLine);
  expect(conformance.container!.options).toBe('--user 1001');
  expect(conformance.strategy!['fail-fast']).toBe(false);
  assertShards(conformance.strategy!.matrix.include!);
  const browserRun = command(conformance, 'pnpm exec playwright test --project=${{ matrix.browser }} --shard=${{ matrix.shard }}/${{ matrix.shards }} --fail-on-flaky-tests');
  before(conformance, command(conformance, 'pnpm build'), browserRun);
  const reader = workflows.get('docs.yml')!.jobs.reader!;
  expect(workflows.get('docs.yml')!.on).toEqual({ workflow_call: null });
  expect(reader.container).toEqual(conformance.container);
  preparation(reader);
  before(reader, command(reader, 'pnpm docs:build'), command(reader, 'pnpm docs:test'));
  expect(reader.steps!.map(item => item.run ?? '').join('\n')).not.toMatch(
    /(?:^|\n)\s*(?:sudo\s+)?(?:apt(?:-get)?\b|pnpm\s+exec\s+playwright\s+install\b)/,
  );
  const gate = ci.jobs.CI!;
  expect(gate.name).toBe('CI'); // Имя обязательного итогового check.
  expect(gate.if).toBe('${{ !cancelled() }}');
  expect(workflows.get('native-compose.yml')!.jobs.result!.if).toBe('${{ !cancelled() }}');
  expect(gate.permissions).toEqual({});
  const required = Object.entries(ci.jobs).filter(([id, job]) => id !== 'CI'
    && job.uses !== './.github/workflows/performance.yml')
    .map(([id, job]) => { admitted(id === 'mutation' ? mutation : job); return id; });
  expect([...gate.needs!].sort()).toEqual(required.sort());
  const verdict = gate.steps!.find(item => item.run)!;
  admitted({ ...gate, if: undefined }, verdict);
  expect(verdict.env?.CHECK_RESULTS).toBe('${{ toJSON(needs) }}');
  // Диагностические workflow вызываются только явно; измеряемый baseline имеет immutable identity.
  expect(ci.jobs.performance!.uses).toBe('./.github/workflows/performance.yml');
  expect(ci.jobs.performance!.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(ci.jobs.performance!.if).toContain("inputs.performance_baseline != ''");
  expect(ci.jobs.performance!.with?.baseline).toBe('${{ inputs.performance_baseline }}');
  const performance = workflows.get('performance.yml')!;
  expect(performance.on).toEqual({ workflow_call: { inputs: {
    baseline: { type: 'string', required: true },
  } } });
  const compare = performance.jobs.compare!;
  expect(compare.strategy).toBeUndefined();
  expect(compare['continue-on-error']).toBeUndefined();
  const baselineGuard = runStep(compare, /\[\[ "\$BASELINE" =~ /);
  admitted(compare, baselineGuard);
  expect(baselineGuard.env?.BASELINE).toBe('${{ inputs.baseline }}');
  expect(baselineGuard.run).toContain('^[0-9a-f]{40}$');
  const checkouts = compare.steps!.filter(item => item.uses?.startsWith('actions/checkout@'));
  expect(checkouts).toHaveLength(2);
  const original = checkouts.find(item => item.with?.path === 'baseline')!;
  expect(original.with?.ref).toBe('${{ inputs.baseline }}');
  for (const checkout of checkouts) {
    admitted(compare, checkout);
    expect(checkout.with?.['persist-credentials']).toBe(false);
    before(compare, baselineGuard, checkout);
  }
  for (const item of compare.steps!) expect(item['continue-on-error']).toBeUndefined();
  const buildPair = runStep(compare, /^pnpm --dir candidate build$/m);
  runtime(compare, buildPair, '24.19.0');
  for (const script of ['consumer-size', 'easing-pair']) {
    const run = runStep(compare, new RegExp('^node candidate/bench/' + script + '\\.mjs baseline candidate ', 'm'));
    admitted(compare, run);
    before(compare, buildPair, run);
  }
  const limits = runStep(compare, /^node candidate\/scripts\/size-gate\.mjs /m);
  before(compare, buildPair, limits);
  expect(buildPair.id).toBe('build');
  expect(limits.if).toBe("${{ !cancelled() && steps.build.outcome == 'success' }}");
  expect(limits.shell).toBe('bash');
  expect(limits.run).toMatch(/^set -euo pipefail$/m);
  for (const dir of ['baseline', 'candidate']) {
    expect(limits.run).toMatch(new RegExp(`^node ${dir}/scripts/size-gate\\.mjs .*\\|\\| motion_size_status=1$`, 'm'));
  }
  expect(limits.run?.trim().endsWith('exit "$motion_size_status"')).toBe(true);
  for (const [name, workflow] of workflows) {
    for (const [jobId, job] of Object.entries(workflow.jobs)) {
      const exports = (job.steps ?? []).filter(item => item.uses?.startsWith('actions/upload-artifact@'));
      if (name === 'release.yml' || name === 'release-compose.yml') continue;
      if (name === 'native-compose.yml') {
        const publishes = jobId === 'desktop-android' || jobId === 'apple';
        const release = exports.filter(step => step.if === 'inputs.release_artifacts');
        expect(release).toHaveLength(publishes ? 1 : 0);
        if (publishes) expect(release[0]!.with?.name).toBe(`compose-maven-${jobId}`);
        for (const exported of exports) {
          expect(['inputs.release_artifacts', 'failure()']).toContain(exported.if);
          expect(exported.with?.['retention-days']).toBe(7);
          if (exported.if === 'inputs.release_artifacts') {
            expect(exported.with?.path).toBe('native/compose/build/repository');
            expect(exported.with?.['if-no-files-found']).toBe('error');
          } else expect(exported.with?.path).toMatch(/^native\/compose\/build\/reports/);
        }
        continue;
      }
      if (name !== 'performance.yml') expect(exports).toHaveLength(0);
      else {
        expect(exports).toHaveLength(1);
        const exported = exports[0]!;
        expect(exported).toBe(job.steps!.at(-1));
        expect(exported.if).toBe('${{ always() }}');
        expect(exported.with?.name).toBe('motion-performance-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}');
        expect(exported.with?.path).toBe('${{ runner.temp }}/motion-performance/\n');
        expect(exported.with?.['retention-days']).toBe(5);
        expect(exported.with?.['if-no-files-found']).toBe('error');
      }
    }
  }
}

describe('Main после очереди', () => {
  const repository = 'example/motion';
  const proof = fileURLToPath(new URL('../.github/scripts/merge_queue_reuse.py', import.meta.url));
  const native = 'Compose SDK compatibility / ';
  const script = `
import json, os, runpy, sys
from pathlib import Path
responses = json.loads(os.environ["RESPONSES"])
def fetch(path):
    if path not in responses:
        raise OSError("no recorded GitHub response")
    return responses[path]
module = runpy.run_path(sys.argv[1])
print(str(module["verified"](Path.cwd(), os.environ, fetch)).lower())
`;

  it.each([
    ['coalesced', true],
    ['direct', true],
    ['final-native', true],
    ['forced', false],
    ['preview', false],
    ['direct-without-run', false],
    ['not-first-parent', false],
    ['missing-prior', false],
    ['missing-native-job', false],
    ['wrong-attempt', false],
    ['failed-required', false],
    ['changed-native-input', false],
    ['changed-native-contract', false],
    ['wrong-base', false],
    ['wrong-repository', false],
  ] as const)('решение по checked Git и ответам GitHub — %s', (scenario, expected) => {
    const root = mkdtempSync(join(tmpdir(), 'motion-queue-proof-'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    const write = (path: string, value: string) => {
      mkdirSync(resolve(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), value);
    };
    const commit = () => { git('add', '-A'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
    try {
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Fixture');
      git('config', 'user.email', 'fixture@example.invalid');
      git('config', 'commit.gpgsign', 'false');
      write('native/compose/model.kt', 'A');
      const a = commit();
      write('native/compose/model.kt', 'B');
      const b = commit();
      write('src/motion/runtime.ts', 'C');
      if (scenario === 'changed-native-input') write('native/compose/model.kt', 'C');
      if (scenario === 'changed-native-contract') write('.github/workflows/native-compose.yml', 'new contract');
      let c = commit();
      let pushBefore = ['direct', 'direct-without-run'].includes(scenario) ? b : a;
      if (scenario === 'not-first-parent') {
        git('checkout', '-qb', 'side', a);
        write('docs/side.md', 'side');
        pushBefore = commit();
        git('checkout', '-q', 'main');
        git('merge', '--no-ff', '-m', 'side parent', 'side');
        c = git('rev-parse', 'HEAD');
      }
      const event = join(root, 'push.json');
      writeFileSync(event, JSON.stringify({
        before: pushBefore, after: c, ref: 'refs/heads/main',
        forced: scenario === 'forced', repository: { full_name: repository },
      }));

      const path = '/repos/' + repository + '/actions';
      const responses: Record<string, unknown> = {};
      function record(id: number, head: string, base: string, ranNative: boolean) {
        const run = {
          id, workflow_id: 1, path: '.github/workflows/ci.yml', head_sha: head,
          event: 'merge_group', status: 'completed', conclusion: 'success', run_attempt: 1,
          head_branch: 'gh-readonly-queue/main/pr-42-' + base,
          repository: { full_name: repository }, head_repository: { full_name: repository },
        };
        if (head === c && scenario === 'wrong-base') run.head_branch = 'gh-readonly-queue/main/pr-42-' + c;
        if (head === c && scenario === 'wrong-repository') run.head_repository.full_name = 'example/fork';
        const jobs = ['CI', native + 'inputs', native + 'result', native + 'apple', native + 'desktop-android']
          .filter(name => !(head === b && scenario === 'missing-native-job' && name === native + 'apple'))
          .map(name => ({
            name, head_sha: head, status: 'completed', run_id: id,
            run_attempt: head === b && scenario === 'wrong-attempt' ? 2 : 1,
            conclusion: head === c && scenario === 'failed-required' && name === 'CI'
              ? 'failure' : !ranNative && [native + 'apple', native + 'desktop-android'].includes(name)
                ? 'skipped' : 'success',
          }));
        responses[path + '/workflows/ci.yml/runs?event=merge_group&head_sha=' + head + '&per_page=2'] =
          { total_count: 1, workflow_runs: [run] };
        responses[path + '/runs/' + id + '/attempts/1/jobs?per_page=100'] =
          { total_count: jobs.length, jobs };
      }
      if (!['direct', 'missing-prior', 'final-native'].includes(scenario)) record(1, b, a, true);
      if (scenario !== 'direct-without-run') record(2, c, b, scenario === 'final-native');
      const result = spawnSync(pythonPath || 'python3', ['-IB', '-c', script, proof], {
        cwd: root, encoding: 'utf8', timeout: 5000,
        env: {
          ...env, RESPONSES: JSON.stringify(responses),
          GITHUB_EVENT_NAME: scenario === 'preview' ? 'pull_request' : 'push',
          GITHUB_EVENT_PATH: event, GITHUB_REF: 'refs/heads/main',
          GITHUB_REPOSITORY: repository, GITHUB_SHA: c,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(String(expected));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('CI: подготовка и полнота проверок', () => {
  it('сохраняет обязательные проверки и потребительские границы', () => assertNativeGraph(sources()));
  it('принимает patch Playwright, но требует образ для другой линии браузеров', () => {
    const [major, minor, patch] = playwrightVersion.split('.').map(Number);
    assertNativeGraph(sources(), `${major}.${minor}.${patch + 1}`);
    const nextMinor = `${major}.${minor + 1}.0`;
    expect(() => assertNativeGraph(sources(), nextMinor)).toThrow(`Playwright ${nextMinor} requires`);
  });
  it.each(['missing-runtime', 'different-runtime', 'browser-download', 'system-install'] as const)(
    'reader использует готовый browser runtime без повторной установки: %s', mutation => {
      const files = sources();
      const docs = parse(files.get('docs.yml')!) as Workflow;
      const reader = docs.jobs.reader!;
      if (mutation === 'missing-runtime') delete reader.container;
      else if (mutation === 'different-runtime') reader.container!.image = reader.container!.image.replace(/:v\d+\.\d+\.\d+/, ':v0.0.0');
      else reader.steps!.splice(reader.steps!.length - 1, 0, {
        shell: 'bash',
        run: mutation === 'browser-download'
          ? 'pnpm exec playwright install --with-deps chromium firefox webkit'
          : 'sudo apt-get install -y libnss3',
      });
      files.set('docs.yml', stringify(docs));
      expect(() => assertNativeGraph(files)).toThrow();
    },
  );
  it('принимает переименование шагов и полный новый порядок browser-долей', () => {
    const files = sources();
    const ci = parse(files.get('ci.yml')!) as Workflow;
    const npm = packageWorkflow(files);
    for (const job of [...Object.values(ci.jobs), ...Object.values(npm.jobs)]) {
      for (const item of job.steps ?? []) item.name = `Другое имя: ${item.name}`;
    }
    // Независимые проверки допускают иной порядок, подготовка и потребители сохраняются.
    const checks = npm.jobs.verify!.steps!;
    const staticCheck = checks.findIndex(item => item.run === 'pnpm check:static');
    const nativeCheck = checks.findIndex(item => item.run === 'pnpm typecheck:native');
    [checks[staticCheck], checks[nativeCheck]] = [checks[nativeCheck]!, checks[staticCheck]!];
    files.set('ci.yml', stringify(ci));
    files.set(packageWorkflowFile, stringify(npm));
    const browser = parse(files.get('browser.yml')!) as Workflow;
    browser.jobs.conformance!.strategy!.matrix.include = ['webkit', 'firefox', 'chromium'].flatMap(browser =>
      [3, 1, 2].map(shard => ({ browser, shard, shards: 3 })));
    files.set('browser.yml', stringify(browser));
    assertNativeGraph(files);
  });

  it.each([
    ['пропущенная доля', [{ browser: 'chromium', shard: 1, shards: 2 }]],
    ['дубликат доли', [{ browser: 'chromium', shard: 1, shards: 2 }, { browser: 'chromium', shard: 1, shards: 2 }]],
    ['противоречивый total', [{ browser: 'chromium', shard: 1, shards: 1 }, { browser: 'chromium', shard: 2, shards: 2 }]],
  ] as const)('отвергает неполное покрытие: %s', (_, bad) => {
    const complete = ['firefox', 'webkit'].map(browser => ({ browser, shard: 1, shards: 1 }));
    expect(() => assertShards([...complete, ...bad])).toThrow();
  });

  it.each(['remove', 'if', 'continue-on-error', 'echo'] as const)('нативный TypeScript обязан исполняться: %s', mutation => {
    const files = sources();
    const npm = packageWorkflow(files);
    const job = npm.jobs.verify!;
    const target = command(job, 'pnpm typecheck:native');
    if (mutation === 'remove') job.steps = job.steps!.filter(item => item !== target);
    else if (mutation === 'echo') target.run = 'echo pnpm typecheck:native';
    else if (mutation === 'if') target.if = false;
    else target['continue-on-error'] = true;
    files.set(packageWorkflowFile, stringify(npm));
    expect(() => assertNativeGraph(files)).toThrow();
  });

  it.each(['runtime-after', 'wrong-floor', 'unobserved-job', 'fake-result', 'skip-package'] as const)('отвергает разрыв потребительского пути: %s', mutation => {
    const files = sources();
    const ci = parse(files.get('ci.yml')!) as Workflow;
    if (mutation === 'unobserved-job') ci.jobs.extra = { 'runs-on': 'ubuntu-latest' };
    else if (mutation === 'fake-result') ci.jobs.CI!.steps![0]!.env!.CHECK_RESULTS = '{"fake":{"result":"success"}}';
    else if (mutation === 'skip-package') ci.jobs.verify!.if = false;
    else {
      const npm = packageWorkflow(files);
      const job = npm.jobs.verify!;
      const floor = job.steps!.find(item => item.with?.['node-version'] === minimumNode)!;
      if (mutation === 'wrong-floor') floor.with!['node-version'] = '24';
      else { job.steps = job.steps!.filter(item => item !== floor); job.steps!.push(floor); }
      files.set(packageWorkflowFile, stringify(npm));
    }
    files.set('ci.yml', stringify(ci));
    expect(() => assertNativeGraph(files)).toThrow();
  });
});

describe('CI: итог обязательных проверок', () => {
  const required = (parse(sources().get('ci.yml')!) as Workflow).jobs.CI!.needs!;
  const success = Object.fromEntries(required.map(key => [key, { result: 'success' }]));
  // Ожидаемая матрица следует назначению событий, независимо от условия workflow.
  const mutationByEvent: Record<string, string> = {
    pull_request: 'skipped', push: 'skipped', merge_group: 'success', workflow_dispatch: 'success',
  };
  const eventResults = (event: string) => ({ ...success, mutation: { result: mutationByEvent[event] } });
  const verdict = (results: unknown, event = 'pull_request') => {
    const program = pythonSetup + (parse(sources().get('ci.yml')!) as Workflow).jobs.CI!.steps![0]!.run!;
    return spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', program], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, CHECK_RESULTS: typeof results === 'string' ? results : JSON.stringify(results),
        EVENT_NAME: event },
    });
  };
  it.each(Object.keys(mutationByEvent))('принимает полный итог на $0', event => {
    const actual = verdict(eventResults(event), event);
    expect(actual.error).toBeUndefined();
    expect(actual.status, actual.stderr).toBe(0);
  });
  it.each(Object.keys(mutationByEvent).flatMap(event =>
    [...required.filter(key => key !== 'mutation'), 'future-check'].flatMap(key =>
      ['failure', 'cancelled', 'skipped'].map(result => ({ event, key, result }))),
  ))('настоящий shell итога проверяет $event/$key=$result', ({ event, key, result }) => {
    const actual = verdict({ ...eventResults(event), [key]: { result } }, event);
    expect(actual.error).toBeUndefined();
    expect(actual.status, actual.stderr).not.toBe(0);
  });
  it.each(['merge_group', 'workflow_dispatch'].flatMap(event => ['failure', 'cancelled', 'skipped']
    .map(result => ({ event, result }))))('требует успех mutation на $event: $result', ({ event, result }) => {
    const actual = verdict({ ...success, mutation: { result } }, event);
    expect(actual.error).toBeUndefined();
    expect(actual.status, actual.stderr).not.toBe(0);
  });
  it.each(['pull_request', 'push'].flatMap(event =>
    ['success', 'failure', 'cancelled'].map(result => ({ event, result })),
  ))('принимает только штатный пропуск mutation на $event: $result', ({ event, result }) => {
    const actual = verdict({ ...success, mutation: { result } }, event);
    expect(actual.error).toBeUndefined();
    expect(actual.status, actual.stderr).not.toBe(0);
  });
  it.each([{}, null, [], { absent: null }, { absent: {} }, { absent: { result: 'unknown' } }, 'not-json'])('не принимает пустой или повреждённый итог: %j', results => {
    expect(verdict(results).status).not.toBe(0);
  });
  it.each(Object.keys(mutationByEvent))('не принимает отсутствующий результат mutation на $0', event => {
    const results = eventResults(event) as Record<string, unknown>;
    delete results.mutation;
    expect(verdict(results, event).status).not.toBe(0);
    for (const result of [null, {}, { result: 'unknown' }]) {
      expect(verdict({ ...results, mutation: result }, event).status).not.toBe(0);
    }
  });
  it('не разрешает неизвестному событию пропустить mutation', () => {
    expect(verdict(eventResults('pull_request'), 'schedule').status).not.toBe(0);
  });

});

describe('CI: проверки выпуска и потребителя пакета', () => {
  it.each([0, 17])('release smoke исполняет проверку stored-date и возвращает отказ %i', code => {
    const item = runStep(packageWorkflow().jobs.verify!, /node scripts\/check-release\.mjs /);
    const actual = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c',
      `node() { if [[ "$1" == -p ]]; then printf '0.0.0\\n'; else printf '%s\\n' "$@"; return ${code}; fi; }\n${item.run}`], {
      encoding: 'utf8', timeout: 5000,
    });
    expect(actual.error).toBeUndefined();
    expect(actual.status, actual.stderr).toBe(code);
    expect(actual.stdout.trim().split('\n')).toEqual(['scripts/check-release.mjs', 'v0.0.0', '--validate-stored-date']);
  });

  it.each([false, true])('package consumer действительно вызывается на runtime floor=%s', floor => {
    const consumers = packageWorkflow().jobs.verify!.steps!.filter(item => item.run?.includes('node scripts/pack-smoke.mjs'));
    const item = consumers[floor ? 1 : 0]!;
    for (const count of [0, 2]) assertPackConsumer(item, floor, count);
    for (const code of [0, 17]) assertPackConsumer(item, floor, 1, code);
    if (floor) assertPackConsumer(item, floor, 1, 0, '24.0.0');
  });

  it('heredoc не может заменить исполнение package consumer', () => {
    const item = packageWorkflow().jobs.verify!.steps!.find(item => item.run?.includes('node scripts/pack-smoke.mjs'))!;
    expect(() => assertPackConsumer({ ...item, run: `cat <<'PRINTED'\n${item.run}PRINTED\n` }, false, 1)).toThrow();
  });
});

describe('CI: проверка безопасности', () => {
  it.each([0, 17])('security вызывает scanner с полной политикой и возвращает отказ %i', code => {
    const ci = parse(sources().get('ci.yml')!) as Workflow;
    assertSecurityStep(runStep(ci.jobs.security!, /test\/ci-trivy-canary\.py verify/), code);
  });

  it('security останавливается до scanner при отказе checksum', () => {
    const ci = parse(sources().get('ci.yml')!) as Workflow;
    assertSecurityStep(runStep(ci.jobs.security!, /test\/ci-trivy-canary\.py verify/), 0, 17);
  });

  it.each([
    ['секреты только высокой severity', (run: string) => run.replaceAll('scan --scanners secret', 'scan --scanners secret --severity HIGH,CRITICAL')],
    ['исключён lockfile', (run: string) => run.replace('"$@" .;', '"$@" --skip-files pnpm-lock.yaml .;')],
    ['поздний config', (run: string) => run.replace('"$@" .;', '"$@" --config=trivy.yaml .;')],
    ['поздний exit-code', (run: string) => run.replace('"$@" .;', '"$@" --exit-code=0 .;')],
    ['поздний include-dev-deps', (run: string) => run.replace('"$@" .;', '"$@" --include-dev-deps=false .;')],
    ['поздний secret ignorefile', (run: string) => run.replaceAll('scan --scanners secret', 'scan --scanners secret --ignorefile accepted.yaml')
      .replaceAll('--ignorefile /dev/null --format', '--ignorefile /dev/null --ignorefile=accepted.yaml --format')
      .replace('"$@" .;', '"$@" --ignorefile=accepted.yaml .;')],
    ['распакован другой архив', (run: string) => run.replace('tar -xzf "$dir/trivy.tgz"', 'tar -xzf "$RUNNER_TEMP/unverified.tgz"')],
    ['scanner распакован в другом месте', (run: string) => 'mkdir "$RUNNER_TEMP/elsewhere"\n' + run.replace(' -C "$dir" trivy', ' -C "$RUNNER_TEMP/elsewhere" trivy')],
  ] as const)('security witness замечает нарушение: %s', (_, mutate) => {
    const ci = parse(sources().get('ci.yml')!) as Workflow;
    const item = runStep(ci.jobs.security!, /test\/ci-trivy-canary\.py verify/);
    expect(mutate(item.run!)).not.toBe(item.run);
    expect(() => assertSecurityStep({ ...item, run: mutate(item.run!) })).toThrow();
  });

  it('security принимает attached flags, порядок и дополняющие списки', () => {
    const ci = parse(sources().get('ci.yml')!) as Workflow;
    const item = runStep(ci.jobs.security!, /test\/ci-trivy-canary\.py verify/);
    const run = item.run!
      .replace('--config /dev/null', '--config=unused.yaml --config=/dev/null')
      .replace('--exit-code 1', '--exit-code=0 --exit-code=1')
      .replaceAll('--scanners vuln,misconfig', '--scanners=misconfig --scanners=vuln')
      .replaceAll('--severity UNKNOWN,HIGH,CRITICAL', '--severity=CRITICAL --severity=HIGH,UNKNOWN')
      .replaceAll('--include-dev-deps', '--include-dev-deps=true')
      .replaceAll('--ignore-unfixed', '--ignore-unfixed=true')
      .replaceAll('scan --scanners secret', 'scan --severity=MEDIUM,LOW --severity=UNKNOWN,HIGH,CRITICAL --scanners=secret')
      .replaceAll('--ignorefile /dev/null', '--ignorefile=unused.yaml --ignorefile=/dev/null')
      .replaceAll('--format json', '--format=json');
    assertSecurityStep({ ...item, run });
  });
});

describe('CI: проверка workflow', () => {
  it.each([{ checksumStatus: 0, toolStatus: 0 }, { checksumStatus: 0, toolStatus: 1 }, { checksumStatus: 17, toolStatus: 1 }])(
    'actionlint передаёт отказ checksum=$checksumStatus/tool=$toolStatus', ({ checksumStatus, toolStatus }) => {
    assertActionlintStep(runStep(packageWorkflow().jobs.verify!, /\/actionlint"/), checksumStatus, toolStatus);
  });

  it.each([
    ['распакован другой архив', (run: string) => run.replace('tar -xzf "$archive"', 'tar -xzf "$RUNNER_TEMP/unverified.tar.gz"')],
    ['поздний tar file', (run: string) => run.replace('tar -xzf "$archive"', 'tar -xzf "$archive" --file="$RUNNER_TEMP/unverified.tar.gz"')],
    ['checksum другого архива', (run: string) => run.replace('"$archive" | sha256sum', '"$RUNNER_TEMP/unverified.tar.gz" | sha256sum')],
    ['checksum не проверяет digest', (run: string) => run.replace('--check --status -', '--status -')],
    ['tool распакован в другом месте', (run: string) => 'mkdir "$RUNNER_TEMP/elsewhere"\n' + run.replace(' -C "$install_dir"', ' -C "$RUNNER_TEMP/elsewhere"')],
  ] as const)('actionlint witness связывает проверенный архив: %s', (_, mutate) => {
    const item = runStep(packageWorkflow().jobs.verify!, /\/actionlint"/);
    expect(mutate(item.run!)).not.toBe(item.run);
    expect(() => assertActionlintStep({ ...item, run: mutate(item.run!) })).toThrow();
  });

  it('actionlint принимает attached output и канонически тот же tar file', () => {
    const item = runStep(packageWorkflow().jobs.verify!, /\/actionlint"/);
    assertActionlintStep({ ...item, run: item.run!.replace('--output "$archive"', '-o"$archive"')
      .replace('tar -xzf "$archive"', 'tar -xz --file="$RUNNER_TEMP/./actionlint.tar.gz"')
      .replace('-C "$install_dir"', '--directory="$RUNNER_TEMP/./actionlint"') });
  });
});

describe('CI: вывод Vitest', () => {
  it('shell Vitest сохраняет код отказа после tee для diagnostics', () => {
    const ci = parse(sources().get('ci.yml')!) as Workflow;
    const program = runStep(ci.jobs.tests!, /(?:^|\n)pnpm (?:exec )?vitest run(?: |$)/).run!;
    const cwd = mkdtempSync(join(tmpdir(), 'motion-ci-vitest-'));
    try {
      for (const code of [0, 17]) {
        const actual = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c',
          `pnpm() { printf 'test diagnostics\\n'; return ${code}; }\n${program}`], {
          cwd, encoding: 'utf8', timeout: 5000,
        });
        expect(actual.error).toBeUndefined();
        expect(actual.status, actual.stderr).toBe(code);
        expect(readFileSync(join(cwd, 'vitest.log'), 'utf8')).toBe('test diagnostics\n');
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});



// Discovery берёт настоящий default config, которым пользуется команда CI, без исполнения suites.
async function assertFullDiscovery(overrides: CliOptions = {}) {
  const vitest = await createVitest({ watch: false, ...overrides });
  try {
    const root = fileURLToPath(new URL('../test/', import.meta.url));
    const expected = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.test.ts'))
      .map(name => resolve(root, name).replaceAll('\\', '/')).sort();
    const actual = (await vitest.globTestSpecifications()).map(spec => spec.moduleId.replaceAll('\\', '/')).sort();
    expect(actual).toEqual(expected);
    expect(vitest.config.testNamePattern).toBeUndefined();
    const driver = await createVitest({ watch: false, config: 'vitest.stryker.driver.config.ts' });
    try {
      const semantic = await driver.globTestSpecifications();
      expect(semantic.length).toBeGreaterThan(0);
      expect(semantic.every(spec => actual.includes(spec.moduleId.replaceAll('\\', '/')))).toBe(true);
      expect(driver.config.environment).toBe(vitest.config.environment);
      expect(driver.config.testNamePattern).toBeUndefined();
    } finally { await driver.close(); }
  } finally { await vitest.close(); }
}

describe('CI: автоматический выбор Vitest', () => {
  it('выбирает все test-файлы, включая fuzz и driver semantic suite, в единственном обычном запуске', () => assertFullDiscovery());
  it('замечает исключение целого класса fuzz-файлов', async () => {
    await expect(assertFullDiscovery({ exclude: ['**/*finiteness-fuzz.test.ts'] })).rejects.toThrow();
  });
});

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bumpAction = (files: Map<string, string>, action: string, sha: string) => mutateFirst(files, source => source.replace(
  new RegExp('(uses:[ \\t]*' + escapeRegExp(action) + '@)[0-9a-f]{40}', 'g'),
  '$1' + sha,
));
const mutateFirst = (files: Map<string, string>, mutate: (source: string) => string) => {
  for (const [name, source] of files) {
    const mutated = mutate(source);
    if (mutated !== source) return new Map(files).set(name, mutated);
  }
  throw new Error('Мутация не изменила ни один workflow');
};
const checkoutPin = /uses:([ \t]*)actions\/checkout@[0-9a-f]{40}/;
const pinMutants: ReadonlyArray<readonly [string, (source: string) => string]> = [
  ['тег вместо SHA', (source) => source.replace(/(actions\/checkout@)[0-9a-f]{40}/, '$1v7')],
  ['изменяемая ветка вместо SHA', (source) => source.replace(/(actions\/checkout@)[0-9a-f]{40}/, '$1main')],
  ['сокращённый SHA', (source) => source.replace(/(actions\/checkout@)[0-9a-f]{40}/, (_, prefix: string) => `${prefix}3d3c42e`)],
  ['чужой владелец action', (source) => source.replace('actions/checkout@', 'someone/checkout@')],
  ['тег в записи `uses :` с пробелом перед двоеточием', (source) => source.replace(checkoutPin, 'uses : actions/checkout@v7')],
  ['reusable workflow из другого репозитория', (source) => source.replace(
    'uses: ./.github/workflows/docs.yml', 'uses: someone/repo/.github/workflows/docs.yml@main')],
];
const decoy = (sha: string) => '      - name: Decoy\n        env:\n          TEXT: |\n'
  + `            uses: actions/checkout@${sha} # v7.0.1\n        run: "true"\n`;

describe('CI: закрепление внешних actions', () => {
  it('закрепляет каждый внешний action полным SHA', () => assertPinned(sources()));

  it.each([...allowedActions])('принимает независимое обновление %s в одном workflow', (action) => {
    const files = sources();
    assertPinned(files);
    assertNativeGraph(files);
    const bumped = bumpAction(files, action, 'f'.repeat(40));
    expect(bumped).not.toEqual(files);
    assertPinned(bumped);
    assertNativeGraph(bumped);
  });

  it.each(pinMutants)('отвергает закрепление: %s', (_, mutate) => {
    const files = sources();
    assertPinned(files);
    expect(() => assertPinned(mutateFirst(files, mutate))).toThrow();
  });

  it('отвергает закрепление в jobs без ожидаемого списка actions: docs.yml', () => {
    const files = sources();
    const docs = files.get('docs.yml')!;
    const broken = new Map(files).set('docs.yml', docs.replace(/(actions\/setup-node@)[0-9a-f]{40}/, '$1v7'));
    expect(() => assertNativeGraph(broken)).toThrow(/закреплён полным SHA/);
  });

  it('читает uses из разобранного YAML: строка внутри многострочного значения не action и не прикрывает тег', () => {
    const files = sources();
    const docs = files.get('docs.yml')!;
    const sha = /actions\/checkout@([0-9a-f]{40})/.exec(docs)![1]!;
    // Строка с корректным закреплением в env лишь текст: она не может ни считаться action, ни компенсировать тег.
    const inert = new Map(files).set('docs.yml', docs + decoy(sha));
    assertPinned(inert);
    const hidden = new Map(files).set('docs.yml', docs.replace(checkoutPin, 'uses : actions/checkout@v7') + decoy(sha));
    expect(() => assertPinned(hidden)).toThrow(/закреплён полным SHA/);
    expect(() => assertNativeGraph(hidden)).toThrow(/закреплён полным SHA/);
  });
});
