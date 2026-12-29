# Разработка Lab Motion

[Что импортировать](README.md) · [Как устроено движение](docs/architecture.md) · [API](docs/api.md)

## Запустить проект

В CI используется Node.js 24. Версия pnpm указана в [package.json](package.json). Из корня проекта выполните:

```sh
pnpm install --frozen-lockfile
pnpm check:static
pnpm test
```

`pnpm test` собирает пакет, сверяет документацию с исходниками и запускает Vitest.
Для проверки команд из [CI](.github/workflows/ci.yml) нужен Bash 4.1 или новее.
В Windows подойдёт Git for Windows. Если Bash не нашёлся, задайте `GIT_BASH_PATH`.

## Проверить изменение

- **Физика пружины:** `pnpm exec vitest run test/spring-ode-oracle.test.ts`.
- **Движение в браузере:** соберите пакет командой `pnpm build`, установите Chromium
  (`pnpm exec playwright install chromium`) и запустите `pnpm test:browser`.
- **Размер:** после сборки запустите `pnpm size`. Для таблицы в README берите байты
  gzip из раздела `import-cost потребителя`, а не размер всего модуля.
- **Скорость:** сравните `pnpm bench` до и после изменения на одной машине.
- **Плагин Vite:** после сборки выполните `node scripts/compiler-acceptance.mjs --trace`.
  Поле `refusal` покажет, почему вызов остался в браузерном коде.

Чтобы повторить сбой браузерного теста из CI, выполните строку `Run locally`
из журнала в Bash из корня проекта. Установите тот же браузер, например
`pnpm exec playwright install webkit`. Если по отдельности тест проходит,
запустите всю группу из того же журнала.

## Документация и примеры

Если изменили поведение API, обновите тест и пример для пользователя.
Страницы из [docs](docs/) входят в npm-пакет и публикуются на сайте VitePress.
Для просмотра правок запустите `pnpm docs:dev`. [Примеры приложений](examples/)
импортируют библиотеку так же, как пользователь.

Для проверки ссылок и импортов без сборки:

```sh
pnpm check:docs-drift
pnpm exec vitest run test/readme-facts.test.ts test/pack-release-boundary.test.ts
```

Для проверки сайта после `pnpm docs:build` запустите `pnpm docs:test`.
Для просмотра сборки вручную — `pnpm docs:preview`. Если сайт доступен из
подпапки, задайте `DOCS_BASE=/имя/` для всех трёх команд.

[Как выпустить новую версию](docs/RELEASES.md)
