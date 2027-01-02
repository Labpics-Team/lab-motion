import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { measureScenario } from './size-gate.mjs';

// Measure the same public import a project would use, including lazy chunks.
// README owns the tasks, the imports and their order. Only numbers are generated.
export async function importSizes(root, update = false) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const file = join(root, 'README.md');
  const source = readFileSync(file, 'utf8');
  const section = /<!-- import-sizes -->([\s\S]*?)<!-- \/import-sizes -->/.exec(source);
  if (!section || !source.includes('pnpm add ' + pkg.name + '@' + pkg.version))
    throw Error('Проверьте версию установки и таблицу импортов в README');
  const rows = section[1].split('\n');
  let count = 0;
  for (const [i, row] of rows.entries()) {
    if (!row.includes('`import ')) continue;
    const match = /`import (\{[^}]+\} from '@labpics\/motion(?:\/[\w/-]+)?')`\s*\|\s*\d+\s*\|\s*$/.exec(row);
    if (!match) throw Error('Не удалось прочитать импорт ' + row);
    const result = await measureScenario({ name: match[1], code: 'export ' + match[1] + ';' }, join(root, 'dist/index.js'));
    if (result.error || !result.totalGzBytes) throw Error(match[1] + ' ' + result.error);
    rows[i] = row.replace(/\d+(?=\s*\|\s*$)/, String(result.totalGzBytes));
    count++;
  }
  if (!count) throw Error('Пустая таблица импортов');
  const next = source.replace(section[1], () => rows.join('\n'));
  if (source !== next) {
    if (!update) throw Error('Изменился вес импортов. Выполните pnpm build && node scripts/import-sizes.mjs --write');
    writeFileSync(file, next);
  }
  return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.info('Измерено импортов', await importSizes(process.cwd(), process.argv.includes('--write')));
