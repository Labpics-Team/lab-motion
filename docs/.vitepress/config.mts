import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { defineConfig } from 'vitepress';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const manifest = readFileSync(new URL('../../dist/api-manifest.json', import.meta.url), 'utf8');
const api = JSON.parse(manifest);
if (api.version !== pkg.version || JSON.stringify(Object.keys(api.entries)) !== JSON.stringify(Object.keys(pkg.exports))) {
  throw new Error('API не соответствует package.json. Выполните pnpm build.');
}

const imports = [`\n[Скачать JSON для ${pkg.version}](./api-manifest.json)`, ''];
for (const key of Object.keys(api.entries).sort()) {
  const { runtime, typeOnly, esmGzipBytes } = api.entries[key];
  imports.push(`### \`${pkg.name + key.slice(1)}\``, '', `**${esmGzipBytes} Б gzip**`, '',
    `JavaScript: \`${runtime.join('`, `')}\``, '');
  if (typeOnly.length) imports.push(`Только типы: \`${typeOnly.join('`, `')}\``, '');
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
          if (req.url?.split('?')[0] !== `${server.config.base}api-manifest.json`) return next();
          res.setHeader('Content-Type', 'application/json');
          res.end(manifest);
        });
      },
    }],
  },
  markdown: {
    config(md) {
      // The same rendered headings feed the static page and VitePress local search.
      md.core.ruler.before('block', 'api-imports', state => {
        if (state.env.relativePath === 'api.md') state.src += '\n' + imports.join('\n');
      });
    },
  },
  buildEnd({ srcDir, outDir }) {
    // Keep relative Markdown links usable under any deployment base.
    writeFileSync(join(outDir, 'api-manifest.json'), manifest);
    const index = [`# ${pkg.name} ${pkg.version}`, '', `> ${pkg.description}`, '',
      `- [Импорты, типы, вес и токены: ${Object.keys(api.entries).length} входов](api-manifest.json)`,
      '', '## Документация', ''];
    for (const page of publishedPages) {
      const source = readFileSync(join(srcDir, page), 'utf8');
      const title = source.match(/^# (.+)$/m)?.[1] ?? page;
      index.push(`- [${title}](${page})`);
      const dest = join(outDir, page);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, source);
    }
    writeFileSync(join(outDir, 'llms.txt'), index.join('\n') + '\n');
  },
  srcExclude: readdirSync(new URL('../', import.meta.url), { recursive: true })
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
