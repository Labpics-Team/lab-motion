# Переход на Lab Motion

```js
import { animate } from '@labpics/motion'

animate('.card', { x: 100 }, { duration: 300 })
```

Время указывайте в миллисекундах. Для движения на пружине опустите
`duration` и передайте одно конечное значение. Вызовите `animate`
с новой целью, пока карточка едет, и пружина подхватит её скорость.

## С Motion

| Motion | Lab Motion |
| --- | --- |
| `animate(el, { x: 100 })` | `animate(el, { x: 100 })` |
| `{ duration: 0.3, delay: 0.1 }` | `{ duration: 300, delay: 100 }` |
| `{ delay: stagger(0.05) }` | `{ stagger: 50 }` |
| `{ type: 'spring', mass: 1, stiffness: 200, damping: 20 }` | `{ spring: { mass: 1, stiffness: 200, damping: 20 } }` |
| `await animate(…)` | `await animate(…).finished` |
| `a.time = 0.5` | `a.seek(500)` |

`pause()`, `play()` и `stop()` управляют текущим переходом. Чтобы повторить
завершённый переход, создайте новый. `stop()` оставляет элемент на месте.
Если нужен возврат к началу, пока переход активен, вызовите `a.seek(0)`
перед `a.stop()`.

## С Anime.js

| Anime.js | Lab Motion |
| --- | --- |
| `animate(cards, { translateX: 100, duration: 300 })` | `animate(cards, { x: 100 }, { duration: 300 })` |
| `translateY: 40` | `y: 40` |
| `delay: stagger(50)` | `stagger: 50` |
| `ease: 'inOutCirc'` | `ease: circInOut` из `@labpics/motion/easing` |

Если карточки должны появиться на своих местах в сетке, достаточно
`reveal(cards, { stagger: 50 })`. Для панели, которую можно раскрыть жестом,
[задайте два положения](getting-started.md#потяните-панель).

## Что проверить при переносе

- `animate` меняет CSS. Для числа вне DOM подойдёт `value`. Для SVG-атрибутов,
  инерции и бесконечных повторов потребуются отдельные решения.
- Проценты и пиксели нельзя смешивать в одном переходе. Задайте начальное
  значение CSS-переменной в той же единице, что и цель.
- Перед удалением элемента проверьте `result.status === 'finished'`.
  [Пример с уведомлением](recipes.md#вернуть-уведомление) показывает, как
  пережить отмену в последний момент.
- При удалении компонента вызовите `scope.dispose()`. Область снимает
  подписки и останавливает анимации в текущем положении. Если элемент
  остаётся на странице, верните нужные стили в самом компоненте.

## С ранних версий Lab Motion

| Раньше | Сейчас |
| --- | --- |
| `animate` из `@labpics/motion/animate` | `animate` из `@labpics/motion` |
| `createAnimateScope(root)` и `destroy()` | `scope(root)` и `dispose()` |
| `controls.cancel()` | `controls.stop()` |
| `new MotionValue(0)` для одного числа | `value(0)` или `scope(root).value(0)` |
| `@labpics/motion/nano` с прямым доступом к `Animation[]` | `@labpics/motion/native` |
| `createBottomSheet` | `snap` для двух позиций или [панель с несколькими остановками](recipes.md#панель-с-несколькими-остановками) |
| `createCarousel` | [Карусель с поддержкой RTL](recipes.md#карусель-с-поддержкои-rtl) |
| `createDragDismiss` | `createPan` для жеста и [presence](presence.md) для удаления |
| `createPullToRefresh` | `createCompositorFollow` для движения. Порог и запрос обновления задаёт компонент |

При повторной передаче той же цели `animate` продолжает движение. Управление
переходит к последнему вызову. Если нужен повтор с начала, задайте
траекторию массивом, например `{ opacity: [0, 1] }`.

У `MotionValue` из `@labpics/motion/driver` повтор `setTarget` с прежним
значением тоже продолжает путь. Для явного перезапуска сначала вызовите
`stop()`. Смена цели сохраняет скорость. Если значение уже на месте
и скорость близка к нулю, дополнительного `onChange` не будет.

При [перестановке элементов](recipes.md#перестановка-списка-или-сетки)
`createReorder` предлагает порядок через `onReorder`. Обновите список в приложении,
затем передайте новый порядок в `update`.
