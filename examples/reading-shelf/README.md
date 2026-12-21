# Полка для чтения

Самостоятельный пример коллекции с добавлением, удалением, состояниями чтения, фильтром и перестановкой. Порядок и состав принадлежат приложению; `@labpics/motion/behaviors/reorder` предлагает перестановку по текущей геометрии, а `@labpics/motion/projection` сопровождает подтверждённое изменение. Данные хранятся только до закрытия страницы.

Из корня репозитория:

```sh
pnpm install --frozen-lockfile
node examples/reading-shelf/prepare.mjs
pnpm exec tsc -p examples/reading-shelf/tsconfig.json
pnpm exec vite build --config examples/reading-shelf/vite.config.mjs
```

При запущенном сервере на порту 4177 smoke-сценарий проверяется командой `node examples/reading-shelf/smoke.mjs`. Переменная `MOTION_BROWSER` выбирает `chromium`, `firefox` или `webkit`; без неё используется Chromium.

## Запуск

Команда ниже запускает сервер и занимает терминал до остановки:

```sh
pnpm exec vite --config examples/reading-shelf/vite.config.mjs --host 127.0.0.1 --port 4177 --strictPort
```

`prepare.mjs` собирает текущий пакет и устанавливает его npm-архив в `node_modules` примера. Для проверки жеста возьмите кнопку «Переместить» мышью или нажмите на ней Enter, затем стрелки и Enter. Escape возвращает порядок до начала клавиатурного жеста; кнопки «Раньше» и «Позже» доступны отдельно. Фильтр, смена направления и добавление обновляют снимок списка.
