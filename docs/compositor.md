# Пружина под пальцем

Пока вы тянете панель, она следует за пальцем. После отпускания браузер
может довести её до цели, даже когда JavaScript занят. Поймайте панель
на полпути, и новый жест начнётся с этого места.

Для двух положений достаточно [`snap`](getting-started.md#потяните-панель).
Здесь разберём, как выбирать между несколькими остановками.

## Прямой ввод

У панели три положения по вертикали с шагом 160 пикселей.
Передавайте события захваченного указателя в `begin`, `move` и `release`.

```typescript
import {
  createCompositorFollow,
} from '@labpics/motion/compositor/follow';

export function trackPanel(panel: HTMLElement) {
  const motion = createCompositorFollow({
    target: panel, property: 'transform', from: 0, to: 0,
    spring: { mass: 1, stiffness: 170, damping: 26 },
    format: y => 'translateY(' + y + 'px)',
    apply: value => { panel.style.transform = String(value); },
    matchMedia: window.matchMedia.bind(window),
  });

  let offset = 0;
  function begin(e: PointerEvent) {
    offset = motion.beginFollow(e.timeStamp / 1000) - e.clientY;
  }
  function move(e: PointerEvent) {
    const y = Math.max(0, Math.min(320, e.clientY + offset));
    motion.follow(y, e.timeStamp / 1000);
  }
  function release(e: PointerEvent) {
    move(e);
    const stop = Math.round(motion.value / 160) * 160;
    motion.settle(stop, e.timeStamp / 1000);
  }
  return { begin, move, release, destroy: () => motion.destroy() };
}
```

- `beginFollow(t)` возвращает текущее положение. Вычтите координату пальца один
  раз, чтобы панель не прыгнула краем к месту касания.
- `follow(y, t)` принимает абсолютное положение. Для прямого ввода нужен
  `apply`, который запишет отформатированное значение.
- `settle(target, t)` отпускает панель к выбранной точке. Передайте время
  отпускания, даже если палец стоял на месте. Тогда панель не унаследует
  скорость давно закончившегося взмаха.

Время в этих трёх вызовах — **секунды** из одного источника. Оно может
повторяться, последнее положение на эту отметку заменит предыдущее.
При отмене жеста можно передать в `settle` прежнюю цель. Системное уменьшение
движения сохраняет прямой ввод и сразу завершает переход после отпускания.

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

```typescript
import {
  compileSpringLinear,
} from '@labpics/motion/compositor';

const easing = compileSpringLinear({
  mass: 1, stiffness: 170, damping: 26,
});
const transition = 'transform 0.6s ' + easing;
```

`compileSpringLinear` возвращает CSS-функцию `linear()`. Длительность перехода
вы задаёте сами. Для `Element.animate` функция `compileSpringPlan` рассчитает
и кадры, и длительность. `compileStaggerPlan` из `@labpics/motion/compositor/stagger`
дополнительно вернёт задержки для каждого элемента. Все три функции можно
вызывать без DOM.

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
