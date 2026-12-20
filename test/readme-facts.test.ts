import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('Опубликованная документация', () => {
  it('каждый импорт из примеров существует в package exports', () => {
    const pages = pkg.files.filter((file: string) => file.startsWith('docs/') && file.endsWith('.md'));
    const docs = pages.map((file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    const imports = [readme, ...docs].flatMap(source => [...source.matchAll(/from ['"](@labpics\/motion(?:\/[^'"]+)?)['"]/g)]
      .map((match) => match[1]));
    expect(imports.length).toBeGreaterThan(0);

    for (const name of new Set(imports)) {
      const subpath = name === '@labpics/motion'
        ? '.'
        : `./${name.slice('@labpics/motion/'.length)}`;
      expect(pkg.exports).toHaveProperty(subpath);
    }
  });

  it('не копирует динамический инвентарь и таблицы размеров в стартовую страницу', () => {
    expect(readme).not.toMatch(/Корневой экспорт \+ \d+/);
    expect(readme).not.toContain('полная таблица всех');
  });

  it('показывает в методике измерений, как проверить размер пакета', () => {
    const benchmark = readFileSync(new URL('../docs/benchmark.md', import.meta.url), 'utf8');
    expect(benchmark).toMatch(/^pnpm size$/m);
    expect(pkg.scripts.size).toBeTruthy();
  });
});


describe('Проверка документации только читает', () => {
  it.each(['--write', '--unknown'])('отклоняет неподдерживаемый режим %s', (argument) => {
    const before = readFileSync(new URL('../README.md', import.meta.url));
    const result = spawnSync(process.execPath, ['scripts/check-docs-facts.mjs', argument], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(64);
    expect(readFileSync(new URL('../README.md', import.meta.url))).toEqual(before);
  });
});
