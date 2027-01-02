# Пружина под пальцем

Для двух положений панели с жестом или кнопкой подойдёт [`snap`](recipes.md#панель-и-карусель).
Чтобы [выбрать остановку после жеста](#панель-с-тремя-остановками) или дождаться
закрытия, возьмите `createCompositorFollow`. Для [перехода в CSS](#пружина-для-css-и-web-animations)
достаточно `springCSS`.

## Шторка с прерываемым закрытием

Нажмите «Доставка», закройте шторку и сразу откройте снова. Она развернётся
на ходу. Если дать ей закрыться, `onGone` уберёт шторку из DOM.

```html
<button id="delivery" type="button" aria-expanded="false">Доставка</button>
```

```js
import { createCompositorFollow } from '@labpics/motion/compositor/follow'
import { createPresenceTransition } from '@labpics/motion/presence'

const button = document.querySelector('#delivery')
const sheet = document.createElement('section')
sheet.textContent = 'Привезём завтра с 10 до 12 часов'
sheet.style.cssText = 'position:fixed; inset:auto 0 0; padding:2rem; background:Canvas; transform:translateY(100%)'

const slide = createCompositorFollow({
  target: sheet, property: 'transform', from: 100, to: 0,
  spring: { response: 420, bounce: 0.2 },
  format: y => 'translateY(' + y + '%)',
  apply: value => { sheet.style.transform = String(value) },
  matchMedia: window.matchMedia.bind(window),
})

const presence = createPresenceTransition({
  enter() {
    if (!sheet.isConnected) button.after(sheet)
    slide.retarget(0)
    return slide
  },
  exit() {
    slide.retarget(100)
    return slide
  },
  onGone() { sheet.remove() },
})

function toggle() {
  const open = button.getAttribute('aria-expanded') !== 'true'
  button.setAttribute('aria-expanded', String(open))
  presence.setPresent(open)
}
button.addEventListener('click', toggle)
```

Верните одну и ту же пружину из `enter` и `exit`. После `retarget` у неё уже
новый `finished`. При повторном открытии запрос на закрытие получит статус
`superseded` и `onGone` не сработает. [Подробнее о завершении](presence.md).

При удалении компонента вызовите `button.removeEventListener('click', toggle)`,
`presence.destroy()`, `slide.destroy()` и `sheet.remove()`.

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
    format: y => 'translateY(' + y + 'px)',
    apply: value => { panel.style.transform = String(value); },
    matchMedia: window.matchMedia.bind(window),
  });

  let offset = 0, stop = 0;
  return bindPointer(handle, {
    axis: 'y',
    pointerDown({ y, event }) { offset = motion.beginFollow(event) - y; },
    pointerMove({ y, event }) { motion.follow(Math.max(0, Math.min(320, y + offset)), event); },
    pointerUp({ event }) {
      stop = Math.round(motion.value / 160) * 160;
      motion.settle(stop, event);
    },
    pointerCancel(t) { motion.settle(stop, t); },
    stop() { motion.destroy(); },
  });
}
```

- `beginFollow(event)` возвращает текущее положение. Вычтите координату пальца один
  раз, чтобы панель не прыгнула краем к месту касания.
- `follow(y, event)` принимает абсолютное положение. Для прямого ввода нужен
  `apply`, который запишет отформатированное значение.
- `settle(target, event)` отпускает панель к выбранной точке. Передайте время
  отпускания, даже если палец стоял на месте. Тогда панель не унаследует
  скорость давно закончившегося взмаха.

Передавайте сам `PointerEvent`. Контроллер прочитает `event.timeStamp`
в миллисекундах. Если передаёте число, нужны **секунды**, например `t`
из `bindPointer`. Координаты `x` и `y` измеряются в пикселях.

При отмене жеста панель возвращается к прежней цели. При удалении компонента
вызовите `dispose()` на результате `trackPanel`.

[Пример с кнопками и управлением фокусом](recipes.md#панель-и-карусель)

## Смена цели на ходу

Для движения за кнопкой или переключателем достаточно [`animate`](api.md).
Когда нужен контроль над одним числом внутри CSS-строки, создайте `CompositorSpring`.

```typescript
import {
  CompositorSpring,
} from '@labpics/motion/compositor';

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

Если карточка должна мягко догонять палец, вызовите `const live = slide.handoffToLive()`
один раз при захвате. Обновляйте `live.setTarget(x)` во время жеста. На отпускании
вызовите `slide.handoffToCompositor(destination)`. После передачи движения
браузеру старый `live` больше не управляет карточкой.

`await slide.finished` вернёт `{ status: 'finished' }` при достижении цели.
При смене цели или вызове `slide.cancel()` прежнее ожидание завершится
с `{ status: 'stopped' }`. У `createCompositorFollow` можно прочитать
`finished` уже после `beginFollow`. Он дождётся и отпускания, и конца движения.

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

`springCSS` возвращает длительность в миллисекундах и кривую `linear()` одной
строкой. Сохраните её в CSS-переменной. В дизайн-системе это можно сделать
при сборке в Node, тогда браузеру хватит готового CSS.

```js
import { springCSS } from '@labpics/motion/compositor'

const lift = springCSS({ response: 420, bounce: 0.2 })
document.documentElement.style.setProperty('--lift', lift)
```

```css
@media (prefers-reduced-motion: no-preference) {
  .tile { transition: transform var(--lift); }
  .tile:is(:hover, :focus-visible) { transform: translateY(-4px); }
}
```

`response` задаёт период пружины в миллисекундах. Время остановки зависит
и от затухания, поэтому берите длительность из результата. Вместо `response`
и `bounce` можно передать `mass`, `stiffness` и `damping`.

- Если нужна своя длительность, `compileSpringLinear(spring)` вернёт только `linear()`.
- Для `Element.animate` функция `compileSpringPlan` рассчитает кадры и длительность.
- Для группы `compileStaggerPlan` из `@labpics/motion/compositor/stagger` добавит задержки.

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
