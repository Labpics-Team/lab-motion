import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { defineConfig } from 'vitepress';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const files = new Map(['api-manifest.json', 'api-manifest.schema.json', 'llms.txt', 'llms-full.txt']
  .map(name => [name, readFileSync(new URL(`../../dist/${name}`, import.meta.url), 'utf8')] as const));
const api = JSON.parse(files.get('api-manifest.json')!);
if (api.version !== pkg.version || JSON.stringify(Object.keys(api.entries)) !== JSON.stringify(Object.keys(pkg.exports))) {
  throw new Error('API не соответствует package.json. Выполните pnpm build.');
}

const imports = [`\n[Скачать JSON для ${pkg.version}](./api-manifest.json) · [JSON Schema](./api-manifest.schema.json) · [Подробная справка](./llms-full.txt)`, ''];
for (const key of Object.keys(api.entries).sort()) {
  const { runtime, typeOnly, esmGzipBytes, symbols, examples } = api.entries[key];
  imports.push(`### \`${pkg.name + key.slice(1)}\``, '', `**${esmGzipBytes} Б gzip**`, '');
  const links = examples.map(({ href, title }: { href: string; title: string }) => `[${title}](./${href})`);
  if (links.length) imports.push(links.join(' · '), '');
  for (const name of runtime) {
    const { signatures, stability } = symbols[name];
    const label = stability === 'deprecated' ? '[Устарело](./migration.md): ' : stability === 'experimental' ? 'Эксперимент: ' : '';
    for (const line of signatures?.map(({ call }: { call: string }) => call) ?? [name]) {
      imports.push(`- ${label}\`${line}\``);
    }
  }
  imports.push('');
  if (typeOnly.length) imports.push(`Только типы: \`${typeOnly.join('`, `')}\``, '');
  const options = typeOnly.filter((name: string) => name.endsWith('Options') && symbols[name].members);
  if (options.length) {
    imports.push('::: details Параметры и единицы', '');
    for (const name of options) {
      const { definition, members } = symbols[name];
      imports.push(`**${name}**`, '');
      if (definition) imports.push(`\`${definition}\``, '');
      for (const { declaration, description } of members) {
        if (definition && !description) continue;
        const hint = description ? ` — ${mdText(description)}` : '';
        imports.push(`- \`${declaration}\`${hint}`);
      }
      imports.push('');
    }
    imports.push(':::', '');
  }
}

// Treat prose from declarations as text, not Vue templates or Markdown links.
function mdText(text: string) {
  return text.replace(/\s+/g, ' ').replace(/[&<>`*_[\]{}\\]/g, c => `&#${c.charCodeAt(0)};`);
}

const chooser = ['| Задача | Что импортировать | Откуда | gzip после сборки |', '| --- | --- | --- | ---: |'];
for (const { key, name, title, href, importGzipBytes } of api.tasks) {
  chooser.push(`| [${title}](./${href}) | \`${name}\` | \`${pkg.name + key.slice(1)}\` | ${importGzipBytes} Б |`);
}

const publishedPages = new Set<string>(pkg.files
  .filter((path: string) => path.startsWith('docs/'))
  .map((path: string) => path.slice('docs/'.length)));

export default defineConfig({
  lang: 'ru-RU',
  title: 'Lab Motion',
  description: 'Пружинные анимации для JavaScript и TypeScript без зависимостей.',
  base: process.env.DOCS_BASE ?? '/',
  lastUpdated: false,
  vite: {
    plugins: [{
      name: 'motion-api-manifest',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = req.url?.split('?')[0];
          if (!url?.startsWith(server.config.base)) return next();
          const name = url.slice(server.config.base.length);
          if (!files.has(name)) return next();
          res.setHeader('Content-Type', name.endsWith('.json') ? 'application/json' : 'text/plain; charset=utf-8');
          res.end(files.get(name));
        });
      },
    }],
  },
  markdown: {
    config(md) {
      // The same rendered headings feed the static page and VitePress local search.
      md.core.ruler.before('block', 'api-imports', state => {
        if (state.env.relativePath === 'api.md') state.src += '\n' + imports.join('\n');
        if (state.env.relativePath === 'index.md') {
          state.src += `\n## Какой импорт выбрать\n\n${chooser.join('\n')}\n\n[Все входы и расчёт веса](./api.md#imports)\n`;
        }
      });
    },
  },
  buildEnd({ srcDir, outDir }) {
    // Keep relative Markdown links usable under any deployment base.
    for (const [name, source] of files) writeFileSync(join(outDir, name), source);
    for (const page of publishedPages) {
      const dest = join(outDir, page);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(join(srcDir, page)));
    }
  },
  srcExclude: readdirSync(new URL('../', import.meta.url), { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => path.endsWith('.md') && !publishedPages.has(path)),
  themeConfig: {
    nav: [
      { text: 'Документация', link: '/getting-started' },
      { text: 'API', link: '/api' },
      { text: 'Рецепты', link: '/recipes' },
      { text: pkg.version, items: [
        { text: '0.6.0', link: 'https://github.com/Labpics-Team/lab-motion/blob/v0.6.0/docs/getting-started.md' },
        { text: '0.5.0', link: 'https://github.com/Labpics-Team/lab-motion/blob/v0.5.0/docs/getting-started.md' },
        { text: 'Все версии', link: 'https://github.com/Labpics-Team/lab-motion/tags' },
      ] },
    ],
    sidebar: [
      { text: 'Начало', items: [
        { text: 'Первый переход', link: '/getting-started' },
        { text: 'Справочник API', link: '/api' },
        { text: 'Рецепты', link: '/recipes' },
        { text: 'Миграция', link: '/migration' },
      ] },
      { text: 'Движение', items: [
        { text: 'Состояние компонента', link: '/bindings' },
        { text: 'React без рендера на кадр', link: '/react' },
        { text: 'Слои и сортировка', link: '/behaviors' },
        { text: 'Появление и уход', link: '/presence' },
        { text: 'Расположение элементов', link: '/projection' },
        { text: 'Переходы по ключу', link: '/smart' },
        { text: 'Токены', link: '/tokens' },
      ] },
      { text: 'Исполнение', items: [
        { text: 'Compositor', link: '/compositor' },
        { text: 'Компилятор Vite', link: '/compiler' },
        { text: 'Архитектура', link: '/architecture' },
        { text: 'Коды ошибок', link: '/errors' },
      ] },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/Labpics-Team/lab-motion' }],
    search: { provider: 'local', options: { translations: {
      button: { buttonText: 'Поиск', buttonAriaLabel: 'Поиск по документации' },
      modal: {
        displayDetails: 'Показать подробности',
        resetButtonTitle: 'Сбросить поиск',
        backButtonTitle: 'Закрыть поиск',
        noResultsText: 'Ничего не найдено',
        footer: {
          selectText: 'выбрать', selectKeyAriaLabel: 'Enter',
          navigateText: 'перейти', navigateUpKeyAriaLabel: 'Стрелка вверх',
          navigateDownKeyAriaLabel: 'Стрелка вниз',
          closeText: 'закрыть', closeKeyAriaLabel: 'Escape',
        },
      },
    } } },
    outline: { label: 'На странице', level: [2, 3] },
    skipToContentLabel: 'К содержанию',
    sidebarMenuLabel: 'Разделы',
    returnToTopLabel: 'Наверх',
    darkModeSwitchLabel: 'Тема',
    lightModeSwitchTitle: 'Светлая тема',
    darkModeSwitchTitle: 'Тёмная тема',
    docFooter: { prev: 'Назад', next: 'Далее' },
    footer: { message: 'MIT. Labpics.' },
    notFound: {
      title: 'Страница не найдена',
      quote: 'Перейдите к документации или воспользуйтесь поиском.',
      linkLabel: 'На главную', linkText: 'На главную',
    },
  },
});
