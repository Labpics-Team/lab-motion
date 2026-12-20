# Lab Motion

Пружины и жесты для веба. **Меньше 1 КБ gzip** для появления целого списка. Без зависимостей.

```sh
pnpm add @labpics/motion
```

```js
import { reveal } from '@labpics/motion'

reveal('.card', { stagger: 35 })
```

Карточки поднимаются на своё место с интервалом 35 мс.
Конечную позицию и прозрачность задаёт ваш CSS.

В Chromium запуск 12 карточек занял **1,42 мс** — [в **3,6 раза быстрее**](https://github.com/Labpics-Team/lab-motion/pull/628),
чем у Motion Mini и Anime.js.

## Поймайте плеер на лету

<p align="center">
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Labpics-Team/lab-motion/760d8ab41dadeafbab1cb9b73ec04ad4e599d918/docs/images/player.png">
  <img width="236" src="https://raw.githubusercontent.com/Labpics-Team/lab-motion/760d8ab41dadeafbab1cb9b73ec04ad4e599d918/docs/images/player.webp" alt="Плеер раскрывается вслед за пальцем. На полпути палец ловит растущую обложку и тянет её обратно.">
</picture>
</p>

Потяните за край обложки. Плеер раскроется, обложка вырастет, а под пальцем останется тот же край. Отпустите и потяните обратно, пока пружина ещё движется.

```js
import { snap } from '@labpics/motion'

const player = snap(handle, [
  [panel, { y: [320, 0] }],
  [cover, { scale: [0.25, 1] }],
])
```

Вложите обложку `cover` в кнопку `handle` на панели `panel`.
Плеер можно раскрыть клавишей Enter или вызовом `player.to(1)`.
После отпускания панель продолжит движение, даже если JavaScript занят.

[Пример с разметкой](docs/getting-started.md#потяните-панель)

## Переключайте на ходу

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.png">
  <img src="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.gif" alt="Подсветка переключателя периода разворачивается на пути к кнопке «Год» и останавливается под кнопкой «Неделя».">
</picture>

Нажмите «Неделя», пока подсветка едет к кнопке «Год».
Пружина подхватит её положение и скорость в момент нажатия.

```js
import { animate } from '@labpics/motion'

function highlight(indicator, button) {
  animate(indicator, {
    x: button.offsetLeft,
    width: button.offsetWidth,
  })
}
```

[Начало работы](docs/getting-started.md) · [Рецепты](docs/recipes.md) · [API](docs/api.md) · [Переход с другой библиотеки](docs/migration.md)

[Участие в проекте](https://github.com/Labpics-Team/lab-motion/blob/main/CONTRIBUTING.md) ·
[Безопасность](https://github.com/Labpics-Team/lab-motion/blob/main/SECURITY.md) · [MIT](LICENSE)
