# Разработка Lab Motion

Назначение и подключение пакета — в [README](README.md), устройство —
в [docs/architecture.md](docs/architecture.md), публичные контракты —
в [документации](docs/index.md).

## Запустить проект

Версии Node и pnpm заданы в `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm check:static
pnpm test
```

`pnpm test` собирает пакет и выполняет Vitest. Для отдельной проверки:

```sh
pnpm exec vitest run test/spring-ode-oracle.test.ts
pnpm exec playwright test --project=chromium
```

Браузерным сценариям нужен собранный `dist` (`pnpm build`) и браузер нужного
проекта (`pnpm exec playwright install webkit`, если упал WebKit). Для отдельного
падения из CI скопируйте строку `Run locally` из журнала и выполните её из корня
репозитория в Bash. Если сбой зависит от соседних сценариев, повторите исходную
команду всей доли из того же журнала.

Проверкам команд workflow нужен
Bash 4.1 или новее; в Windows используется Git for Windows, явный путь —
`GIT_BASH_PATH`. Полный состав CI задают [workflows](.github/workflows/ci.yml).

Математическое ядро проверяется без DOM и глобальных часов.
Поведение DOM, WAAPI и layout проверяется в настоящем браузере.
При изменении публичного поведения обновите соответствующий тест и справку.
Команда `pnpm size` показывает, сколько весит каждый импорт после сборки и сжатия.
Для сравнения скорости на одной машине запустите `pnpm bench` до и после изменения.
Для отладки плагина Vite после сборки выполните
`node scripts/compiler-acceptance.mjs --trace`. Поле `refusal` подскажет,
почему плагин оставил вызов в браузерном коде.

## Документация и примеры

`docs/` одновременно служит исходником сайта VitePress.
Навигация находится в `docs/.vitepress/`; примеры в `examples/` используют
публичные импорты.

```sh
pnpm docs:dev
pnpm docs:build
pnpm docs:preview
```

`pnpm docs:test` проверяет собранный сайт. Для подпапки задайте
`DOCS_BASE=/имя/` при сборке и preview.

## Доставка

[Выпуск версии](docs/RELEASES.md) описывает команды публикации.
Общий порядок review и merge находится в
[Labpics delivery](https://github.com/Labpics-Team/.github/blob/main/docs/delivery.md).
