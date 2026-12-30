import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));

// The same Markdown is served online and included in the package.
test('every packaged documentation page is readable', async ({ page }) => {
  const pages: string[] = pkg.files.filter((file: string) => file.startsWith('docs/'));
  for (const file of pages) {
    const response = await page.goto(file.slice(5).replace(/\.md$/, '.html'));
    expect(response?.status(), file).toBe(200);
    await expect(page.getByRole('main'), file).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 }), file).toBeVisible();
  }
});

test('start, read and navigate without runtime failures', async ({ page, baseURL }, info) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== new URL(baseURL!).origin) failures.push(request.url());
  });
  await page.goto('');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru-RU');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Lab Motion');
  await page.screenshot({ path: info.outputPath('home.png'), fullPage: true });
  await page.getByRole('link', { name: 'Начать', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Начало работы[\s\u200b]*$/);
  await expect(page.locator('main')).toContainText('pnpm add @labpics/motion');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('guide.png'), fullPage: true });
  await page.locator('main').getByRole('link', { name: 'Полный API' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^API[\s\u200b]*$/);
  expect(failures).toEqual([]);
});

test('spring settings drive the switch and export usable code', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText(text: string) { document.documentElement.dataset.copied = text; } },
  }));
  await page.goto('');
  const demo = page.locator('.spring-demo');
  const year = demo.getByRole('button', { name: 'Год' });
  await year.click();
  const bar = demo.locator('[aria-hidden]');
  await expect.poll(async () => Math.abs((await bar.boundingBox())!.x - (await year.boundingBox())!.x)).toBeLessThan(2);
  await demo.getByRole('slider', { name: /response/ }).press('ArrowRight');
  await demo.getByRole('slider', { name: /bounce/ }).press('ArrowRight');
  const copy = demo.getByRole('button', { name: 'Копировать' });
  await copy.click();
  await expect(page.locator('html')).toHaveAttribute('data-copied', /response: 430, bounce: 0.25/);
  await demo.getByRole('button', { name: 'CSS' }).click();
  await copy.click();
  const css = await page.locator('html').getAttribute('data-copied');
  expect(css).toMatch(/^transition: transform [\d.]+ms linear\(.+\);$/);
  expect(await page.evaluate((text) => {
    const style = document.createElement('div').style;
    style.cssText = text!;
    return style.transitionProperty;
  }, css)).toBe('transform');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('link', { name: 'Перенести анимацию с GSAP' }).click();
  await expect(page.getByRole('heading', { name: 'С GSAP' })).toBeInViewport();
});

test('documentation index links to the packaged API and recipes', async ({ request, baseURL }) => {
  const index = await request.get('llms.txt');
  const text = await index.text();
  expect(text).toContain(`${pkg.name} ${pkg.version}`);
  expect(text).toContain('](api-manifest.json)');
  for (const page of ['api.md', 'recipes.md']) {
    expect(text).toContain(`](${page})`);
    const response = await request.get(new URL(page, baseURL).href);
    expect(await response.text()).toBe(readFileSync(new URL(`../../${page}`, import.meta.url), 'utf8'));
  }
});

test('find a public import and download the matching package index', async ({ page, request }) => {
  await page.goto('api.html');
  const main = page.getByRole('main');
  const download = main.getByRole('link', { name: `Скачать JSON для ${pkg.version}` });
  const response = await request.get(new URL((await download.getAttribute('href'))!, page.url()).href);
  expect(await response.text()).toBe(readFileSync(new URL('../../../dist/api-manifest.json', import.meta.url), 'utf8'));
  const api = await response.json();
  expect(Object.keys(api.entries).sort()).toEqual(Object.keys(pkg.exports).sort());
  expect(api.entries['.'].typeOnly).toContain('MotionValue');
  expect(api.entries['./driver'].runtime).toContain('MotionValue');
  const headings = main.locator('h3 > code');
  const names = await headings.allTextContents();
  expect(names.filter(name => name.startsWith(pkg.name)).sort()).toEqual(
    Object.keys(pkg.exports).map(key => pkg.name + key.slice(1)).sort(),
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Поиск по документации', exact: true }).click();
  const search = page.locator('.VPLocalSearchBox');
  await search.locator('input').fill('createSpringLinearCache');
  await search.locator('a[href]').first().click();
  await expect(headings.filter({ hasText: /^@labpics\/motion\/compositor$/ })).toBeInViewport();
});

test('search finds an API and returns to the reader', async ({ page }) => {
  await page.goto('getting-started.html');
  await page.getByRole('button', { name: 'Поиск по документации', exact: true }).click();
  const search = page.locator('.VPLocalSearchBox');
  await search.locator('input').fill('MotionValue');
  const results = search.locator('a[href]');
  await expect(results.first()).toBeVisible();
  const destination = await results.first().getAttribute('href');
  await results.first().click();
  await expect(page).toHaveURL(new URL(destination!, page.url()).href);
  await expect(search).toBeHidden();
  await expect(page.locator('main')).toContainText('MotionValue');
  // SPA history changes do not update the browser's :target state.
  const targetId = decodeURIComponent(new URL(destination!, page.url()).hash.slice(1));
  expect(targetId).not.toBe('');
  await expect(page.locator(`[id=${JSON.stringify(targetId)}]`)).toBeFocused();
  await expect(page.getByRole('button', { name: 'Поиск по документации', exact: true })).not.toBeFocused();
});

test('content remains available with JavaScript disabled', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto(new URL('getting-started.html', baseURL).href);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Начало работы[\s\u200b]*$/);
    await expect(page.locator('main')).toContainText('motion.dispose()');
    await page.locator('main').getByRole('link', { name: 'Полный API' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^API[\s\u200b]*$/);
  } finally {
    await context.close();
  }
});

test('dark and reduced-motion preferences keep the page usable', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('getting-started.html');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Начало работы[\s\u200b]*$/);
  expect(await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('guide-dark.png'), fullPage: true });
});

for (const [opening, dismissal] of [
  ['button', 'Escape'], ['shortcut', 'Escape'], ['button', 'pointer'],
] as const) {
  test(`${opening} search restores focus after ${dismissal}`, async ({ page }) => {
    await page.goto('getting-started.html');
    const button = page.getByRole('button', { name: 'Поиск по документации', exact: true });
    const origin = opening === 'button'
      ? button
      : page.locator('main').getByRole('link', { name: 'Полный API', exact: true });
    await origin.focus();
    await page.keyboard.press(opening === 'button' ? 'Enter' : 'Control+k');
    const search = page.locator('.VPLocalSearchBox');
    await expect(search.locator('input')).toBeFocused();
    await page.keyboard.type('MotionValue');
    await expect(search.locator('a[href]').first()).toBeVisible();
    if (dismissal === 'Escape') {
      await page.keyboard.press('Escape');
    } else {
      const close = search.getByRole('button', { name: 'Закрыть поиск', exact: true });
      if (await close.isVisible()) await close.click();
      else await search.locator('.backdrop').click({ position: { x: 4, y: 4 } });
    }
    await expect(search).toBeHidden();
    await expect(origin).toBeFocused();
  });
}

test('section navigation works on desktop and mobile', async ({ page }) => {
  await page.goto('getting-started.html');
  const sidebar = page.locator('.VPSidebar');
  const menu = page.getByRole('button', { name: 'Разделы', exact: true });
  if (await menu.isVisible()) await menu.click();
  await expect(sidebar.getByRole('link', { name: 'Рецепты', exact: true })).toBeInViewport();
  await sidebar.getByRole('link', { name: 'Рецепты', exact: true }).click();
  await expect(page).toHaveURL(/recipes\.html$/);
  await expect(page.getByRole('main')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
