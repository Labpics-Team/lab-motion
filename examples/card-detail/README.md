# Атлас материалов

Карточка ↔ подробности. Открытие, закрытие, смена выбранного материала, изменение текста, размер окна, клавиатурная навигация и режим без движения сохраняют данные и фокус приложения. Проекция получает те же DOM-элементы до и после изменения геометрии; выбор и содержимое хранятся только в приложении.

Из корня репозитория:

```sh
pnpm install --frozen-lockfile
node examples/card-detail/test.mjs
pnpm exec tsc -p examples/card-detail/tsconfig.json
pnpm exec vite build --config examples/card-detail/vite.config.mjs
```

Тест собирает текущий пакет, устанавливает его npm-архив и проверяет пример в Chromium, Firefox и WebKit.

Для просмотра выполните `node examples/card-detail/prepare.mjs`, затем `pnpm exec vite --config examples/card-detail/vite.config.mjs`. Нажмите карточку, затем Escape или «К подборке»; попробуйте быстро открыть другую карточку, изменить текст и сузить окно. Кнопка «Без движения» останавливает переход.
