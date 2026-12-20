import { readFileSync } from 'node:fs';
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

  it('показывает установку опубликованного пакета', () => {
    expect(readme).toContain(`pnpm add ${pkg.name}`);
  });
});
