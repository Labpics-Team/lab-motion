# Пружина под пальцем

Для двух положений панели достаточно [`snap`](recipes.md#панель-и-карусель).
Если нужно дождаться закрытия или [выбрать остановку после жеста](#панель-с-тремя-остановками),
используйте `createCompositorFollow`. Для [перехода в CSS](#пружина-для-css-и-web-animations) хватит `springCSS`.

## Шторка с прерываемым закрытием

Откройте шторку, закройте и тут же нажмите кнопку ещё раз. Шторка развернётся
с текущей скоростью и останется на экране. Пример для 0.7.0.

```html
<button type="button" aria-controls="sheet" aria-expanded="false">Подробности</button>
<section id="sheet" hidden
  style="position:fixed; inset:auto 0 0; padding:2rem; background:Canvas; border-top:1px solid; transform:translateY(100%)">
  Доставка завтра с 10:00 до 12:00
</section>
```

```js
import { createCompositorFollow } from '@labpics/motion/compositor/follow'
import { createPresenceTransition } from '@labpics/motion/presence'

const button = document.querySelector('[aria-controls="sheet"]')
const sheet = document.getElementById('sheet')
if (!(button instanceof HTMLButtonElement) || !sheet) {
  throw new Error('Добавьте шторку и кнопку перед запуском примера')
}

const slide = createCompositorFollow({
  target: sheet, property: 'transform', from: 100, to: 0,
  spring: { response: 420, bounce: 0.2 },
  format: y => `translateY(${y}%)`,
  apply: value => { sheet.style.transform = String(value) },
  matchMedia: window.matchMedia.bind(window),
})

const presence = createPresenceTransition({
  enter() {
    sheet.hidden = false
    slide.retarget(0)
    return slide
  },
  exit() {
    slide.retarget(100)
    return slide
  },
  onGone() { sheet.hidden = true },
})

const toggle = () => {
  const open = button.getAttribute('aria-expanded') !== 'true'
  button.setAttribute('aria-expanded', String(open))
  presence.setPresent(open)
}
button.addEventListener('click', toggle)
```

Верните одну и ту же пружину из `enter` и `exit`. После `retarget` у неё уже
новый `finished`. При повторном открытии `setPresent(false)` завершится со
статусом `superseded`, а `onGone` не сработает. Прячьте шторку только в `onGone`.

При удалении компонента вызовите `button.removeEventListener('click', toggle)`,
`presence.destroy()` и `slide.destroy()` в таком порядке.

## Панель с тремя остановками

У панели три положения по вертикали с шагом 160 пикселей.
Отпустите ручку между ними. Панель доедет до ближайшей остановки.

```typescript
import { bindPointer } from '@labpics/motion'
import { createCompositorFollow } from '@labpics/motion/compositor/follow'

export function trackPanel(panel: HTMLElement, handle: HTMLElement) {
  const motion = createCompositorFollow({
    target: panel, property: 'transform', from: 0, to: 0,
    spring: { response: 420, bounce: 0.2 },
    format: y => `translateY(${y}px)`,
    apply: value => { panel.style.transform = String(value); },
    matchMedia: window.matchMedia.bind(window),
  });

  let offset = 0, stop = 0;
  return bindPointer(handle, {
    axis: 'y',
    pointerDown({ y, t }) { offset = motion.beginFollow(t) - y; },
    pointerMove({ y, t }) { motion.follow(Math.max(0, Math.min(320, y + offset)), t); },
    pointerUp({ t }) {
      stop = Math.round(motion.value / 160) * 160;
      motion.settle(stop, t);
    },
    pointerCancel(t) { motion.settle(stop, t); },
    stop() { motion.destroy(); },
  });
}
```

- `beginFollow(t)` возвращает текущее положение. Вычтите координату пальца один
  раз, чтобы панель не прыгнула краем к месту касания.
- `follow(y, t)` принимает абсолютное положение. Для прямого ввода нужен
  `apply`, который запишет отформатированное значение.
- `settle(target, t)` отпускает панель к выбранной точке. Передайте время
  отпускания, даже если палец стоял на месте. Тогда панель не унаследует
  скорость давно закончившегося взмаха.

`bindPointer` передаёт координаты в пикселях и `t` в секундах. Если слушаете
события сами, передавайте сам `PointerEvent`: `motion.beginFollow(event)`,
`motion.follow(y, event)`, `motion.settle(stop, event)`. Число `event.timeStamp`
задано в миллисекундах, его нельзя подставлять вместо `t`.

При отмене жеста панель возвращается к прежней цели. При удалении компонента
вызовите `dispose()` на результате `trackPanel`.

[Пример с кнопками и управлением фокусом](recipes.md#панель-и-карусель)

## Смена цели на ходу

Для движения за кнопкой или переключателем достаточно [`animate`](api.md).
Когда нужен контроль над одним числом внутри CSS-строки, создайте `CompositorSpring`.

```typescript
import { CompositorSpring } from '@labpics/motion/compositor';

const card = document.querySelector<HTMLElement>('.card')!;
const slide = new CompositorSpring({
  target: card, property: 'transform', from: 0, to: 240,
  spring: { mass: 1, stiffness: 170, damping: 26 },
  format: x => 'translateX(' + x + 'px)',
  apply: value => { card.style.transform = String(value); },
  matchMedia: window.matchMedia.bind(window),
});
slide.start();
```

После смены цели вызовите `slide.retarget(120)`. Пружина подхватит положение
и скорость на текущем отрезке кривой. В точке излома используется скорость
следующего отрезка. Для точного совпадения с экраном оставьте `fill: 'both'`
и линейную связь числа с координатой.

Чтобы карточка мягко догоняла палец, вызовите `const live = slide.handoffToLive()`
один раз при захвате. Обновляйте `live.setTarget(x)` во время жеста. На отпускании
вызовите `slide.handoffToCompositor(destination)`. После передачи движения
браузеру старый `live` больше не управляет карточкой.

`await slide.finished` возвращает `{ status: 'finished' }` при достижении цели
и `{ status: 'stopped' }` после `slide.cancel()` или смены цели на ходу.
Если прочитать `motion.finished` между `beginFollow` и `settle`, ожидание
продолжится до конца движения после отпускания.

Чтобы удержать позу, вызовите `slide.handoffToLive().stop()`. Сам `slide.stop()`
снимает браузерный эффект, и под ним может оказаться прежний стиль.
При удалении карточки вызовите `slide.destroy()`.

## Каскад от центра списка

```typescript
import {
  CompositorStaggerGroup,
} from '@labpics/motion/compositor/stagger';

const rows = Array.from(
  document.querySelectorAll<HTMLElement>('.row'),
);
const list = new CompositorStaggerGroup({
  targets: rows, property: 'transform', from: 24, to: 0,
  spring: { mass: 1, stiffness: 170, damping: 26 },
  gap: 40, staggerFrom: 'center',
  format: y => 'translateY(' + y + 'px)',
  apply: (i, value) => { rows[i]!.style.transform = String(value); },
});
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
if (!reduced.matches) list.start();
```

Первыми стартуют центральные строки, через 40 мс — их соседи.
`list.retarget(i, y)` меняет цель одной строки, `list.retargetAll(y)` — всех сразу.
В обоих случаях каскад не повторяется. При удалении списка вызовите `list.destroy()`.

Параметр группы `reducedMotion: true` убирает только задержки.
Чтобы оставить строки на своих местах, пропустите запуск, как в примере.

## Пружина для CSS и Web Animations

[Настройте пружину и скопируйте CSS](index.md#настройте-пружину) или вызовите
`springCSS` для получения длительности и `linear()` одной строкой. Для дизайн-системы
можно вызвать её при сборке и записать результат в CSS-переменную.

```js
import { springCSS } from '@labpics/motion/compositor'

const transition = `transform ${springCSS({ response: 420, bounce: 0.2 })}`
```

`response` — период пружины в миллисекундах. Длительность зависит и от затухания:
чем больше `bounce` (от 0 до 1, не включая 1), тем дольше виден отскок.
Вместо этой пары можно передать `mass`, `stiffness` и `damping`.

- Свою длительность укажите вместе с `compileSpringLinear(spring)`: она вернёт только `linear()`.
- Для `Element.animate` используйте `compileSpringPlan`: она рассчитает кадры и длительность.
- Для группы `compileStaggerPlan` из `@labpics/motion/compositor/stagger` добавит задержки элементов.

## Как браузер выполняет движение

`motion.tier` показывает возможности среды на момент создания контроллера.
`motion.mode` показывает текущее исполнение — `compositor` или `fallback`.

| `tier` | Что происходит |
| --- | --- |
| `reduced` | Переданный `matchMedia` сообщает об уменьшении движения. Цель применяется сразу |
| `compositor` | Браузер проигрывает Web Animations. В WebKit пружина задаётся явными кадрами, в Chromium и Firefox — через `linear()` |
| `waapi-no-linear` | Не хватает поддержки `linear()`. Значения обновляются через `requestAnimationFrame` и `apply` |
| `raf` | Нет `Element.animate`. Кадры также передаются в `apply` |
| `ssr` | Нет DOM и переданного `requestFrame` |

Для диагностики доступны `resolveCompositorTier({ target, matchMedia })`,
`supportsLinearEasing()` и `supportsCompositor(target)`. На практике движение
`transform` и `opacity` чаще продолжится при занятом JavaScript, чем изменение
размеров, требующее пересчёта раскладки.
