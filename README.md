# Lab Motion

Анимации для JavaScript и TypeScript без зависимостей. Если нажать «Неделя», пока подсветка едет к кнопке «Год», пружина развернётся на ходу.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.png">
  <img src="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.gif" alt="Подсветка переключателя периода разворачивается на пути к кнопке «Год» и останавливается под кнопкой «Неделя».">
</picture>

**Примеры для 0.7.0.** Ветка `main` может опережать [версию в npm](https://www.npmjs.com/package/@labpics/motion).
Для уже установленного пакета откройте [0.6.0](https://github.com/Labpics-Team/lab-motion/blob/v0.6.0/docs/getting-started.md), [0.5.0](https://github.com/Labpics-Team/lab-motion/blob/v0.5.0/docs/getting-started.md) или [другой тег](https://github.com/Labpics-Team/lab-motion/tags). Номер покажет `pnpm list @labpics/motion`.

```sh
pnpm add @labpics/motion
```

```js
import { animate } from '@labpics/motion'

animate('.card', { x: 240 })
```

Вызовите `animate` снова с другим `x`, чтобы сменить цель. [Код переключателя](docs/getting-started.md).

## Что импортировать

| Задача | Импорт | gzip, байт | Когда выбрать |
| --- | --- | ---: | --- |
| Показать список | `import { reveal } from '@labpics/motion'` | 814 | Карточки появляются по очереди, конечный вид задаёт CSS |
| Привязать жест | `import { bindPointer } from '@labpics/motion'` | 892 | Вы сами решаете, как двигать элемент |
| Сдвинуть элемент один раз | `import { animate } from '@labpics/motion/native'` | 996 | Достаточно `translate: '240px'` и нативных `Animation[]` |
| [Двигать несколько слоёв](docs/behaviors.md#параллакс-от-одного-значения) | `import { createParallax } from '@labpics/motion/behaviors'` | 1 003 | У фона и переднего плана один источник движения |
| Получить переход для CSS | `import { springCSS } from '@labpics/motion/compositor'` | 1 981 | Нужны время и кривая, а кадры рисует браузер |
| Анимировать число | `import { MotionValue } from '@labpics/motion/driver'` | 1 967 | Вы сами рисуете кадр, например на Canvas |
| Потянуть панель | `import { snap } from '@labpics/motion'` | 3 056 | Два положения, жест или нажатие |
| [Перехватить шторку](docs/compositor.md#шторка-с-прерываемым-закрытием) | `import { createCompositorFollow } from '@labpics/motion/compositor/follow'` | 6 333 | Нужно выбрать цель после жеста или дождаться закрытия |
| Сменить цель на ходу | `import { animate } from '@labpics/motion'` | 12 369 | Нужны независимые `x`, `y` и подхват скорости |
| Сохранить прежний код | `import { animate } from '@labpics/motion/animate'` | 14 836 | Уже используете `onComplete` и `cancel()` |

Размеры для 0.7.0: каждый именованный импорт собран отдельно с минификацией esbuild и сжат gzip. Если взять несколько функций, общий код попадёт в сборку один раз в пределах одного входа.

## Один жест двигает всю сцену

Для параллакса не нужно запускать анимацию на каждом слое. Вызов `move` меняет только контейнер. Фон проходит четверть пути, деревья — весь путь.

```js
import { createParallax } from '@labpics/motion/behaviors'

const scene = document.querySelector('.scene')
const sky = scene.querySelector('.sky')
const trees = scene.querySelector('.trees')
const plane = createParallax(scene, [[sky, 0.25], [trees, 1]])
plane.move(40, 8) // фон — на (10, 2) px, деревья — на (40, 8) px
```

[Подключите пружину](docs/behaviors.md#параллакс-от-одного-значения) через `x.onChange(plane.move)`. При удалении сцены отпишитесь от изменений и вызовите `plane.dispose()`.

## Пружина в CSS

`springCSS` возвращает длительность и кривую `linear()` одной строкой.

```js
import { springCSS } from '@labpics/motion/compositor'

const lift = springCSS({ response: 420, bounce: 0.2 })
document.documentElement.style.setProperty('--lift', lift)
```

```css
@media (prefers-reduced-motion: no-preference) {
  .tile { transition: transform var(--lift); }
  .tile:hover { transform: translateY(-4px); }
}
```

`response` задаёт период пружины в миллисекундах. Чтобы [убрать элемент после закрытия](docs/compositor.md#шторка-с-прерываемым-закрытием), дождитесь окончания движения через `createPresenceTransition`.

[Рецепты](docs/recipes.md) · [API](docs/api.md) · [Фреймворки](docs/bindings.md) · [Переход с другой библиотеки](docs/migration.md)

[Участие в проекте](https://github.com/Labpics-Team/lab-motion/blob/main/CONTRIBUTING.md) · [Безопасность](https://github.com/Labpics-Team/lab-motion/blob/main/SECURITY.md) · [MIT](LICENSE)
