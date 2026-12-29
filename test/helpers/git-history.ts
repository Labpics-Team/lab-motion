import { spawnSync } from 'node:child_process';
import { expect } from 'vitest';

type Changes = Record<string, string | null>;
type Mark = `:${number}`;

// fast-import считает байты, в том числе в кириллических комментариях и CRLF.
const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;

export function gitHistory(cwd: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  function git(args: string[], input = '') {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', input });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  }
  git(['init', '-q', '-b', 'main']);

  const commits: string[] = [];
  function commit(branch: string, changes: Changes, parents: [] | [Mark] | [Mark, Mark] = []): Mark {
    const mark: Mark = `:${commits.length + 1}`;
    const [first, second] = parents;
    // merge добавляет родителя, но не объединяет деревья: изменения заданы от первого родителя.
    let entry = `commit refs/heads/${branch}\nmark ${mark}\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n`;
    entry += data('fixture\n');
    if (first) entry += `from ${first}\n`;
    if (second) entry += `merge ${second}\n`;
    for (const [path, text] of Object.entries(changes)) {
      entry += text === null ? `D ${path}\n` : `M 100644 inline ${path}\n${data(text)}`;
    }
    commits.push(`${entry}\nget-mark ${mark}\n`);
    return mark;
  }

  function checkout() {
    const ids = git(['fast-import', '--quiet', '--done'], commits.join('') + 'done\n').split(/\r?\n/);
    expect(ids).toHaveLength(commits.length);
    git(['-c', 'core.autocrlf=false', 'reset', '--hard', '-q', 'HEAD']);
    return (mark: Mark) => {
      const id = ids[Number(mark.slice(1)) - 1];
      if (!id) throw new Error(`Git fast-import: отсутствует объект ${mark}`);
      return id;
    };
  }

  return { env, git, commit, checkout };
}
