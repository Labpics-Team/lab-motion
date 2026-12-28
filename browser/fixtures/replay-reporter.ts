import path from 'node:path';
import type { FullConfig, Reporter, Suite, TestCase } from '@playwright/test/reporter';

const literal = (text: string) => text.replace(/[.*+?^\$\{\}()|[\]\\]/g, '\\$&');
const shellWord = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";

function replay(root: string, test: TestCase): string | undefined {
  const { file, line, column } = test.location;
  const source = path.relative(root, file);
  const project = test.parent.project()?.name;
  if (!project || !source || path.isAbsolute(source) || source === '..' || source.startsWith('..' + path.sep)) return;

  const titles = test.titlePath().filter(Boolean);
  const values = [project, source, ...titles, ...test.tags];
  if (values.some(value => /[\u0000-\u001f\u007f]/.test(value))) return;

  // Playwright's grep text includes the hierarchy and can insert declared tags between titles.
  const tags = test.tags.length ? '(?: (?:' + test.tags.map(literal).join('|') + '))*' : '';
  const title = '^ ?' + titles.map(literal).join(tags + ' ') + tags + '$';
  const selector = literal(source.split(path.sep).join('/')) + '$:' + line + ':' + column;
  // CI prints this for local Bash, including Git Bash without a pnpm shell shim.
  // MSYS would otherwise translate the /.../ grep pattern into a Windows path.
  return "MSYS2_ARG_CONV_EXCL='*' ./node_modules/.bin/playwright test --project=" + shellWord(project) + ' ' + shellWord(selector)
    + ' --grep=' + shellWord('/' + title + '/') + ' --fail-on-flaky-tests';
}

export default class ReplayReporter implements Reporter {
  private suite?: Suite;
  private root = '';

  onBegin(config: FullConfig, suite: Suite): void {
    this.root = config.configFile ? path.dirname(config.configFile) : config.rootDir;
    this.suite = suite;
  }

  onEnd(): void {
    for (const test of this.suite?.allTests() ?? []) {
      const outcome = test.outcome();
      if (outcome !== 'unexpected' && outcome !== 'flaky') continue;
      const command = replay(this.root, test);
      if (command) process.stdout.write('Run locally: ' + command + '\n');
    }
  }

  printsToStdio(): boolean {
    return true;
  }
}
