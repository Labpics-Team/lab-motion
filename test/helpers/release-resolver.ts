import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bashExecutable } from './bash.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const bash = bashExecutable();
const beforeSha = 'b'.repeat(40);
export const mainSha = git(['rev-parse', 'HEAD']);
export const replayBase = '851a37c9ff53beb3f46f466c0d1f1e92130fb46d';

export function git(args: string[], cwd = root): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
}

export function withCheckout(ref: string, run: (workspace: string) => void) {
  const fixture = mkdtempSync(join(tmpdir(), 'labmotion-release-checkout-'));
  const origin = join(fixture, 'origin.git');
  const workspace = join(fixture, 'repo');
  try {
    // У CI может не быть локального main. В этом origin он заканчивается на v0.3.0.
    git(['init', '--bare', '--quiet', origin]);
    git(['fetch', '--quiet', '--no-tags', root,
      'refs/tags/v0.3.0:refs/tags/v0.3.0', 'refs/tags/v0.2.0:refs/tags/v0.2.0'], origin);
    git(['update-ref', 'refs/heads/main', replayBase], origin);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], origin);
    git(['clone', '--quiet', '--no-checkout', origin, workspace]);
    git(['-c', `core.hooksPath=${join(fixture, 'disabled-hooks')}`, 'checkout', '--quiet', '--detach', ref], workspace);
    run(workspace);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

export function runStep(body: string, env: Record<string, string>, cwd = root) {
  const script = `
export GITHUB_OUTPUT
GITHUB_OUTPUT=$(mktemp)
trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
${body}`;
  const result = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 10_000,
  });
  if (result.error) throw result.error;
  const outputs = Object.fromEntries(result.stdout.split(/\r?\n/)
    .filter((line) => /^[a-z_]+=/.test(line)).map((line) => line.split('=')));
  return { status: result.status, log: `${result.stdout}\n${result.stderr}`, outputs };
}

type Event = {
  readonly before?: string | null;
  readonly after?: string | null;
  readonly input?: string;
  readonly ref?: string;
  readonly previousSha?: string;
  readonly tag?: 'absent' | 'direct' | 'annotated' | 'api-401' | 'api-403' | 'api-500' | 'network';
  readonly tagSha?: string;
};

export function resolveVersion(body: string, {
  before, after = '1.10.0', input = '', ref = 'refs/heads/main', previousSha = beforeSha,
  tag = 'absent', tagSha = replayBase,
}: Event) {
  const script = `
gh() {
  [[ "$1" == "api" ]] || return 90
  case "$2" in
    "repos/$GITHUB_REPOSITORY/contents/package.json?ref=$GITHUB_SHA")
      [[ -z "$INPUT_VERSION" && "$AFTER" != unavailable ]] || return 94
      printf '%s\\n' "$AFTER" ;;
    "repos/$GITHUB_REPOSITORY/contents/package.json?ref=${beforeSha}")
      [[ "$GITHUB_EVENT_NAME" == push && "$BEFORE" != unavailable ]] || return 95
      printf '%s\\n' "$BEFORE" ;;
    "repos/$GITHUB_REPOSITORY/git/matching-refs/tags/$EXPECTED_TAG")
      case "$TAG" in
        absent) return 0 ;;
        direct) printf 'commit\\t%s\\n' "$TAGGED_SOURCE_SHA" ;;
        annotated) printf 'tag\\tannotated-object\\n' ;;
        *) echo "forced tag lookup failure: $TAG" >&2; return 1 ;;
      esac ;;
    "repos/$GITHUB_REPOSITORY/git/tags/annotated-object")
      printf 'commit\\t%s\\n' "$TAGGED_SOURCE_SHA" ;;
    *) return 91 ;;
  esac
}
${body}`;
  return runStep(script, {
    GITHUB_EVENT_NAME: before === undefined ? 'workflow_dispatch' : 'push',
    GITHUB_REF: ref, GITHUB_REPOSITORY: 'Labpics-Team/lab-motion', GITHUB_SHA: mainSha,
    BEFORE_SHA: before === undefined ? '' : previousSha,
    BEFORE: before ?? 'unavailable', AFTER: after ?? 'unavailable', INPUT_VERSION: input,
    TAG: tag, TAGGED_SOURCE_SHA: tagSha, EXPECTED_TAG: `v${input || after}`,
  });
}
