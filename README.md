# Lab Motion

Пружинные анимации для JavaScript и TypeScript без зависимостей. Смените цель на ходу, и пружина подхватит текущую скорость.

[Попробовать в одном HTML-файле](https://github.com/Labpics-Team/lab-motion/blob/v0.7.0/docs/getting-started.md) · [Справочник 0.7.0](https://github.com/Labpics-Team/lab-motion/blob/v0.7.0/docs/api.md)

```sh
pnpm add @labpics/motion@0.7.0
```

Уже установили пакет? Сверьте `pnpm list @labpics/motion` с версией документации.
[0.6.0](https://github.com/Labpics-Team/lab-motion/blob/v0.6.0/docs/getting-started.md) · [0.5.0](https://github.com/Labpics-Team/lab-motion/blob/v0.5.0/docs/getting-started.md) · [Все версии](https://github.com/Labpics-Team/lab-motion/tags)

<!-- #region imports -->
## Что импортировать

<!-- import-sizes -->
| Задача | Импорт | gzip, байт |
| --- | --- | ---: |
| Показать карточки по очереди | `import { reveal } from '@labpics/motion'` | 813 |
| Подключить свой жест | `import { bindPointer } from '@labpics/motion'` | 890 |
| Сдвинуть элемент один раз и получить `Animation[]` | `import { animate } from '@labpics/motion/native'` | 974 |
| Анимировать число со своими часами | `import { MotionValue } from '@labpics/motion/driver'` | 2064 |
| Сдвигать связанные слои одной записью | `import { createParallax } from '@labpics/motion/behaviors'` | 1003 |
| Получить длительность и кривую для CSS | `import { springCSS } from '@labpics/motion/compositor'` | 1767 |
| Перетаскивать панель между двумя позициями | `import { snap } from '@labpics/motion'` | 3018 |
| Перехватить шторку и дождаться закрытия | `import { createCompositorFollow } from '@labpics/motion/compositor/follow'` | 6410 |
| Менять `x` и `y` на ходу с сохранением скорости | `import { animate } from '@labpics/motion'` | 12344 |
| Сохранить код с `onComplete` и `cancel()` | `import { animate } from '@labpics/motion/animate'` | 14633 |
<!-- /import-sizes -->

Каждый импорт измерен отдельно после сборки и минификации esbuild. Размер в приложении зависит от сборщика и общего кода.
<!-- #endregion imports -->

## Сменить цель на ходу

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.png">
  <img src="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.gif" alt="Подсветка переключателя периода разворачивается на пути к кнопке «Год» и останавливается под кнопкой «Неделя».">
</picture>

```js
import { animate } from '@labpics/motion'

animate('.card', { x: 240 }, { spring: { response: 420, bounce: 0.2 } })
```

Повторите вызов с другим `x` во время движения. `response` задаёт период в миллисекундах, `bounce` — силу отскока.
[Код переключателя](docs/getting-started.md) · [Шторка с прерываемым закрытием](docs/compositor.md#шторка-с-прерываемым-закрытием) · [Пружина для CSS](docs/compositor.md#пружина-для-css-и-web-animations)

[Рецепты](docs/recipes.md) · [API](docs/api.md) · [Переход с другой библиотеки](docs/migration.md)

[Участие в проекте](https://github.com/Labpics-Team/lab-motion/blob/main/CONTRIBUTING.md) ·
[Безопасность](https://github.com/Labpics-Team/lab-motion/blob/main/SECURITY.md) · [MIT](LICENSE)
