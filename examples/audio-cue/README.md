# Монтажная шкала

Черновой лист для проверки границ четырёх фрагментов интервью. Монтажёр перемещает курсор нативной шкалой, переходит между фрагментами, оставляет заметку и сохраняет или удаляет точки монтажа. Время, заметки и точки принадлежат приложению; установленный `@labpics/motion` управляет визуальным переходом курсора. Пример не воспроизводит аудио и не выдаёт графические сегменты за измеренную звуковую волну.

Из корня репозитория после `pnpm install --frozen-lockfile`:

```sh
node examples/audio-cue/prepare.mjs
pnpm exec tsc -p examples/audio-cue/tsconfig.json
pnpm exec vite build --config examples/audio-cue/vite.config.mjs
pnpm exec vite preview --config examples/audio-cue/vite.config.mjs --host 127.0.0.1 --port 4180
```

В другом терминале запустите `node examples/audio-cue/smoke.mjs` для Chromium. Для Firefox и WebKit задайте `MOTION_BROWSER=firefox` или `MOTION_BROWSER=webkit`. Проверьте шкалу с клавиатурой и указателем, в режиме RTL и с отключённым движением. Чтобы проверить восстановление из кэша браузера, откройте другую страницу в той же вкладке и нажмите «Назад».
