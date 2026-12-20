# Рецепты

| Задача | Примеры |
| --- | --- |
| Прервать анимацию | [Вернуть уведомление](#вернуть-уведомление) · [Снова открыть диалог](#диалог-с-прерываемым-закрытием) |
| Работать со списком | [Показать по очереди](getting-started.md#покажите-список) · [Переместить карточки](#независимые-цели-для-группы-элементов) · [Изменить порядок](#перестановка-списка-или-сетки) |
| Реагировать на прокрутку | [Появление в окне](#появление-в-окне) · [Привязка к прокрутке](#движение-при-прокрутке) |
| Управлять жестом | [Плеер](getting-started.md#потяните-панель) · [Слежение](#слежение-за-указателем) · [Инерция](#перетаскивание-с-инерцией) · [Панель и карусель](#прямой-ввод-панель-и-карусель) |
| Связать с компонентом | [React и Solid](#анимации-принадлежащие-компоненту) · [Загрузка файла](#карточка-загрузки-одна-модель-разные-движения) · [Навигация](#навигация-выбор-и-клавиатурный-фокус-независимы) |

## Вернуть уведомление

Вызывайте `dismiss` по таймеру. Пока уведомление исчезает, вызов `keep`
при наведении или фокусе вернёт его на место. Удаление отменится.

```typescript
import { animate } from '@labpics/motion';

export async function dismiss(notice: HTMLElement) {
  const hide = animate(notice, { opacity: 0, y: 12 });
  const { status } = await hide.finished;
  if (status === 'finished') notice.remove();
}

export function keep(notice: HTMLElement) {
  return animate(notice, { opacity: 1, y: 0 });
}
```

## Независимые цели для группы элементов

Передайте элементы списком, если движение у всех одинаковое. Когда у каждой
карточки своя точка, сначала вычислите координаты, затем запустите переходы.

```typescript
import { scope } from '@labpics/motion';

export function arrange(root: HTMLElement) {
  const ui = scope(root);
  return {
    move(items: { card: HTMLElement; x: number; y: number }[]) {
      for (const { card, x, y } of items) ui.animate(card, { x, y });
    },
    dispose: () => ui.dispose(),
  };
}
```

`x` и `y` задают смещение в пикселях. При новом вызове `move` каждая карточка
сменит цель на ходу. При удалении списка вызовите `dispose()`.

<details>
<summary>Пример для существующего кода с createAnimateScope</summary>

```typescript
import { createAnimateScope } from '@labpics/motion/animate';

export function mountGroupMotion(root: HTMLElement) {
  const motion = createAnimateScope(root);
  return {
    move(items: readonly { element: HTMLElement; x: number; y: number }[]) {
      for (const { element, x, y } of items) {
        motion.animate(element, { x, y }, { duration: 240, ease: t => t });
      }
    },
    destroy: () => motion.destroy(),
  };
}
```

</details>

## Появление в окне

Начните переход, когда видна половина карточки. Каждая карточка появится один раз.

```typescript
import { reveal } from '@labpics/motion';
import { inView } from '@labpics/motion/in-view';

const stop = inView('.card', card => {
  reveal(card);
}, { amount: 0.5 });
```

Чтобы реагировать при каждом входе, верните из обработчика функцию для выхода
из области видимости. `stop()` прекратит наблюдение за всеми карточками.

## Движение при прокрутке

Прокрутите страницу в обе стороны. Карточки пройдут от 0 до 100 пикселей
и вернутся вместе с прокруткой. При уменьшении движения они сразу займут
конечное положение. Вызовите `const stop = followScroll()` после появления
карточек. Для отключения прокрутки вызовите `stop()`.

<details>
<summary>Код followScroll</summary>

```typescript
import { createScrollObserver, scrubBinding } from '@labpics/motion/scroll';
import { createTimeline } from '@labpics/motion/timeline';

export function followScroll() {
  const cards = document.querySelectorAll<HTMLElement>('.card');
  const timeline = createTimeline({
    clock: 'external',
    matchMedia: window.matchMedia.bind(window),
    segments: [{ from: 0, to: 100, duration: 2, onStep: x => {
      for (const card of cards) card.style.translate = x + 'px';
    } }],
  });
  const observer = createScrollObserver({ onProgress: scrubBinding(timeline) });
  const sync = () => observer.update({
    pos: scrollY, contentLength: document.documentElement.scrollHeight,
    viewportLength: innerHeight,
  });
  window.addEventListener('scroll', sync, { passive: true });
  window.addEventListener('resize', sync);
  sync();

  return () => {
    window.removeEventListener('scroll', sync);
    window.removeEventListener('resize', sync);
    timeline.cancel();
  };
}
```

</details>

## Анимации, принадлежащие компоненту

Сохраните [`mountMotion`](getting-started.md#компонент-и-очистка) как
`card-motion.ts`. Функция подключает анимацию списка и кнопку повтора.
Она возвращает функцию очистки.

### React

Возвращайте функцию очистки из `useEffect`. При повторном монтировании
в StrictMode каждый запуск получит свою область.

<!-- recipe:animate-scope-react -->
```typescript
import { createElement, useEffect, useRef } from 'react';
import { mountMotion } from './card-motion.js';

export function ScopedCard() {
  const root = useRef<HTMLElement>(null);
  useEffect(() => mountMotion(root.current!), []);
  return createElement('section', { ref: root },
    createElement('button', { 'data-replay': '', type: 'button' }, 'Повторить'),
    createElement('div', { className: 'item' }, 'Карточка'),
  );
}
```

### Solid

Подключите движение в `onMount` и передайте очистку в `onCleanup`.
Этот пример создаёт разметку на клиенте.

<!-- recipe:animate-scope-solid -->
```typescript
import { onCleanup, onMount } from 'solid-js';
import { mountMotion } from './card-motion.js';

export function SolidScopedCard(): HTMLElement {
  const root = document.createElement('section');
  root.innerHTML = '<button data-replay type="button">Повторить</button>' +
    '<div class="item">Карточка</div>';
  onMount(() => {
    const dispose = mountMotion(root);
    onCleanup(dispose);
  });
  return root;
}
```

## Слежение за указателем

Чтобы метка догоняла указатель по горизонтали, закрепите её в левом краю
окна через `position: fixed` и `left: 0`. Задайте `pointer-events: none`,
чтобы метка не мешала нажимать на кнопки.

Вызовите `const stop = followPointer(marker)`. При удалении метки вызовите `stop()`.

<details>
<summary>Код followPointer</summary>

```typescript
import { MotionValue } from '@labpics/motion/driver';
import { asRequestFrame } from '@labpics/motion/frame';

export function followPointer(marker: HTMLElement) {
  const x = new MotionValue({
    initial: 0,
    spring: { mass: 1, stiffness: 200, damping: 20 },
    clamp: false,
    requestFrame: asRequestFrame(),
  });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let target = 0;
  x.onChange(value => { marker.style.translate = value + 'px'; });
  const follow = () => reduced.matches ? x.snapTo(target) : x.setTarget(target);
  const move = (e: PointerEvent) => { target = e.clientX; follow(); };
  window.addEventListener('pointermove', move);
  reduced.addEventListener('change', follow);

  return () => {
    window.removeEventListener('pointermove', move);
    reduced.removeEventListener('change', follow);
    x.destroy();
  };
}
```

</details>

## Перетаскивание с инерцией

Бросьте карточку вдоль оси X и перехватите на ходу. Она движется в пределах
300 пикселей. Стиль `touch-action: pan-y` оставит вертикальную прокрутку странице.

Подключите жест через `const stop = dragCard(card)`.
При удалении карточки вызовите `stop()`.

<details>
<summary>Код dragCard</summary>

```typescript
import { createDrag } from '@labpics/motion/gestures';

export function dragCard(card: HTMLElement) {
  const events = new AbortController();
  const { signal } = events;
  const drag = createDrag({
    axis: 'x', bounds: { x: { min: 0, max: 300 } }, rubberBand: 0,
    matchMedia: window.matchMedia.bind(window),
    requestFrame: requestAnimationFrame.bind(window),
    onStep: x => { card.style.translate = x + 'px'; },
  });
  const point = (e: PointerEvent) => ({ x: e.clientX, y: e.clientY, t: e.timeStamp / 1000 });
  let active: number | undefined;
  card.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || active !== undefined) return;
    card.setPointerCapture(e.pointerId);
    active = e.pointerId;
    drag.pointerDown(point(e));
  }, { signal });
  card.addEventListener('pointermove', e => {
    if (e.pointerId !== active) return;
    if (e.pointerType && !e.buttons) cancel(e);
    else drag.pointerMove(point(e));
  }, { signal });
  card.addEventListener('pointerup', e => {
    if (e.pointerId !== active) return;
    active = undefined;
    drag.pointerUp(point(e));
  }, { signal });
  const cancel = (e: PointerEvent) => {
    if (e.pointerId !== active) return;
    active = undefined;
    if (card.hasPointerCapture(e.pointerId)) card.releasePointerCapture(e.pointerId);
    drag.pointerCancel();
  };
  card.addEventListener('pointercancel', cancel, { signal });
  card.addEventListener('lostpointercapture', cancel, { signal });

  return () => {
    events.abort();
    if (active !== undefined && card.hasPointerCapture(active)) card.releasePointerCapture(active);
    drag.pointerCancel();
  };
}
```

</details>

## Изменить размер карточки

Переключите CSS-класс внутри `layout`. Так же можно перенести карточку
в другой контейнер.

```typescript
import { layout } from '@labpics/motion';

const card = document.querySelector<HTMLElement>('.card')!;
layout(card, () => { card.classList.toggle('large'); });
```

<details>
<summary>FLIP по двум измерениям вручную</summary>

Задайте карточке `transform-origin: 0 0`. Снимите первый прямоугольник
до смены класса, второй — сразу после.

```typescript
import { createFlip } from '@labpics/motion/flip';

const card = document.querySelector<HTMLElement>('.card')!;
const flip = createFlip({
  matchMedia: window.matchMedia.bind(window),
  requestFrame: requestAnimationFrame.bind(window),
  onStep: ({ tx, ty, sx, sy }) => {
    card.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + sx + ',' + sy + ')';
  },
  onRest: () => { card.style.transform = ''; },
});
const first = card.getBoundingClientRect();
card.classList.toggle('large');
flip.play(first, card.getBoundingClientRect());
```

</details>

## Диалог с прерываемым закрытием

Укажите внутри `<dialog>` контейнер `[data-panel]`. Вызовите
`const view = bindAnimatedDialog(dialog)` после создания разметки.

- `view.setPresent(true)` откроет диалог или вернёт его на полпути к закрытию.
- `view.setPresent(false)` и Escape начнут закрытие. В конце перехода
  `dialog.close()` вернёт фокус.
- `view.destroy()` закроет диалог сразу и снимет обработчик Escape.

<details>
<summary>Код bindAnimatedDialog</summary>

<!-- recipe:presence-dialog -->
```typescript
import { animate } from '@labpics/motion/animate';
import { createPresenceTransition } from '@labpics/motion/presence';

export function bindAnimatedDialog(dialog: HTMLDialogElement) {
  const panel = dialog.querySelector<HTMLElement>('[data-panel]');
  if (!panel) throw new TypeError('В диалоге отсутствует [data-panel]');
  const spring = { mass: 1, stiffness: 240, damping: 28 };
  const presence = createPresenceTransition({
    initiallyPresent: dialog.open,
    enter: () => {
      if (!dialog.open) {
        panel.style.opacity = '0';
        panel.style.transform = 'translateY(12px)';
        dialog.showModal();
      }
      return animate(panel, { opacity: 1, y: 0 }, { spring });
    },
    exit: () => animate(panel, { opacity: 0, y: 12 }, { spring }),
    onGone: () => dialog.close(),
  });
  const onCancel = (event: Event) => {
    event.preventDefault();
    presence.setPresent(false);
  };
  dialog.addEventListener('cancel', onCancel);
  return {
    setPresent: presence.setPresent,
    get state() { return presence.state; },
    get finished() { return presence.finished; },
    destroy() {
      dialog.removeEventListener('cancel', onCancel);
      try { presence.destroy(); } finally { dialog.close(); }
    },
  };
}
```

</details>

Оставьте диалог в DOM до конца перехода. Если нужно дождаться нескольких
анимаций, верните их массив из `exit`. [Подробнее о появлении и уходе](presence.md).

## Карточка загрузки: одна модель, разные движения

Пусть полоса прогресса растёт, даже когда пользователь держит карточку нажатой.
Вызовите `bindUploadMotion` один раз. Подайте в `update` новые данные при
изменении прогресса или состояния кнопки.

```typescript
const view = bindUploadMotion({
  surface, progress, complete,
});
view.update({
  pressed: true, status: 'uploading', progress: 0.4,
});
```

Задайте полосе `transform-origin: left center`. Обновляйте `aria-valuenow`
по фактическому прогрессу файла. При удалении карточки вызовите `view.destroy()`.

<details>
<summary>Код bindUploadMotion</summary>

```typescript
import { animate } from '@labpics/motion/animate';
import { createMotionBinding } from '@labpics/motion/bindings';

export interface UploadMotionModel {
  readonly pressed: boolean;
  readonly status: 'idle' | 'uploading' | 'complete';
  readonly progress: number;
}

export function bindUploadMotion(
  parts: { surface: HTMLElement; progress: HTMLElement; complete: HTMLElement },
) {
  const spring = { mass: 1, stiffness: 240, damping: 28 };
  return createMotionBinding(
    (model: UploadMotionModel) => ({
      surface: { scale: model.pressed ? 0.97 : 1 },
      progress: { scaleX: Math.max(0, Math.min(1, model.progress)) },
      complete: { opacity: model.status === 'complete' ? 1 : 0 },
    }),
    {
      surface: goal => animate(parts.surface, goal, { spring }),
      progress: goal => animate(parts.progress, goal, { spring }),
      complete: goal => animate(parts.complete, goal, { spring }),
    },
  );
}
```

</details>

## Навигация: выбор и клавиатурный фокус независимы

При переходе по Tab подсветка текущей страницы остаётся на месте.
Второй индикатор движется за фокусом. Сохраните видимую рамку фокуса
и `aria-current` у выбранной ссылки.

```typescript
const view = bindNavigationMotion({
  selection, focus,
});
view.update({
  selected: 'news', focused: 'photos', items,
});
```

- Разместите оба индикатора в общем контейнере с `position: relative`.
  Задайте им `position: absolute`, `left: 0`, `width: 1px`,
  `transform-origin: left center` и `pointer-events: none`.
- Для `items` измерьте сами ссылки. У каждой — уникальный `key`, смещение `x`
  от левого края контейнера и `width` в пикселях, в том числе при RTL.
- При выходе фокуса передайте `focused: null`. После изменения текста или
  размеров обновите измерения. При удалении навигации вызовите `view.destroy()`.

<details>
<summary>Код bindNavigationMotion</summary>

```typescript
import { animate } from '@labpics/motion/animate';
import { createMotionBinding } from '@labpics/motion/bindings';

interface NavigationMotionModel {
  selected: string;
  focused: string | null;
  items: readonly { key: string; x: number; width: number }[];
}

export function bindNavigationMotion(targets: {
  selection: HTMLElement;
  focus: HTMLElement;
}) {
  const spring = { mass: 1, stiffness: 280, damping: 30 };
  return createMotionBinding(
    (model: NavigationMotionModel) => {
      const selected = model.items.find(item => item.key === model.selected);
      const focused = model.focused === null ? selected
        : model.items.find(item => item.key === model.focused);
      if (!selected || !focused) throw new RangeError('Пункт отсутствует в измеренной навигации');
      return {
        selection: { x: selected.x, scaleX: selected.width },
        focus: { x: focused.x, scaleX: focused.width, opacity: model.focused === null ? 0 : 1 },
      };
    },
    {
      selection: goal => animate(targets.selection, goal, { spring }),
      focus: goal => animate(targets.focus, goal, { spring }),
    },
  );
}
```

</details>

## Каскад состояний взаимодействия без гонок

Наведение увеличивает кнопку. Нажатие уменьшает её, даже если указатель
вышел за край. При начале перетаскивания кнопка переходит к новому
масштабу без промежуточного скачка.

```typescript
const button = bindInteractionScale(element);
button.setHovered(true);
button.setPressed(true);
button.setInteraction({
  hovered: false, pressed: false, dragging: true,
});
```

<details>
<summary>Код bindInteractionScale</summary>

```ts
import { MotionValue } from '@labpics/motion/driver';
import { createStateCascade } from '@labpics/motion/behaviors';

export function bindInteractionScale(element: HTMLElement) {
  const state = createStateCascade<{ scale: number }>();
  state.createLayer({ scale: 1 });
  const hover = state.createLayer();
  const press = state.createLayer();
  const drag = state.createLayer();
  const value = new MotionValue({
    initial: 1,
    spring: { mass: 1, stiffness: 200, damping: 26 },
  });
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const original = element.style.getPropertyValue('scale');
  const priority = element.style.getPropertyPriority('scale');
  const render = (scale: number) => element.style.setProperty('scale', String(scale));
  const offValue = value.onChange(render);
  render(1);
  const apply = (target: number) => {
    if (media.matches) value.snapTo(target);
    else value.setTarget(target);
  };
  const offState = state.subscribe(({ changed }) => {
    if (Object.hasOwn(changed, 'scale')) apply(changed.scale!);
  });
  const onPreference = () => apply(state.get('scale')!);
  media.addEventListener('change', onPreference);
  let disposed = false;
  return {
    setHovered(active: boolean) { if (active) hover.set({ scale: 1.03 }); else hover.clear(); },
    setPressed(active: boolean) { if (active) press.set({ scale: 0.97 }); else press.clear(); },
    setInteraction(input: { hovered: boolean; pressed: boolean; dragging: boolean }) {
      state.batch(() => {
        if (input.hovered) hover.set({ scale: 1.03 }); else hover.clear();
        if (input.pressed) press.set({ scale: 0.97 }); else press.clear();
        if (input.dragging) drag.set({ scale: 1.02 }); else drag.clear();
      });
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      media.removeEventListener('change', onPreference);
      offState();
      offValue();
      state.destroy();
      value.destroy();
      if (original) element.style.setProperty('scale', original, priority);
      else element.style.removeProperty('scale');
    },
  };
}
```

</details>

`button.destroy()` вернёт исходный `scale`.
[Как меняется приоритет состояний](behaviors.md#каскад-визуальных-намерений).

## Прямой ввод: панель и карусель

Если у панели два положения, вложите кнопку `handle` в панель и задайте высоту хода.
Теперь панель можно открыть нажатием, потянуть и поймать на полпути.

```js
import { snap } from '@labpics/motion'

const sheet = snap(handle, [[panel, { y: [320, 0] }]])
closeButton.onclick = () => sheet.to(0)
```

[Добавьте обложку](getting-started.md#потяните-панель), чтобы она росла вместе с панелью.
Для нескольких остановок можно [выбрать цель по скорости броска](compositor.md).

| Пример | Что нужно в разметке |
| --- | --- |
| `mountSnapPanel(root)` | Внутри `[data-panel]` разместите `[data-handle]` с `touch-action: none` и кнопку `[data-close]`. Кнопку `[data-open]` поставьте снаружи |
| `mountPagedCarousel(root)` | Внутри `[data-viewport]` с `overflow: hidden` расположите ленту `[data-track]` с `touch-action: pan-y`. Рядом добавьте кнопки `[data-previous]`, `[data-next]` и подпись `[data-page-status]` с `role="status"` |

У панели три положения — 0, 160 и 320 пикселей. Страницы в ленте идут в ряд
и занимают всю ширину окна карусели. При удалении компонента вызовите
функцию, которую вернул `mountSnapPanel` или `mountPagedCarousel`.

<details>
<summary>Код панели и карусели с общим обработчиком жестов</summary>

<!-- compositor-follow-recipes:start -->
```typescript
import { createCompositorFollow, type CompositorFollow } from '@labpics/motion/compositor/follow';

function pointerInput(
  handle: HTMLElement, motion: CompositorFollow, axis: 'clientX' | 'clientY',
  limit: (value: number) => number,
  release: (value: number, t: number, cancelled: boolean) => void,
) {
  const events = new AbortController();
  let active: { id: number; coordinate: number; origin: number } | undefined;
  const cancel = () => {
    const id = active?.id;
    active = undefined;
    if (id !== undefined && handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  };
  const valueAt = (e: PointerEvent) => limit(active!.origin + e[axis] - active!.coordinate);
  handle.addEventListener('pointerdown', (e) => {
    if (active || !e.isPrimary || e.button !== 0) return;
    active = { id: e.pointerId, coordinate: e[axis], origin: motion.beginFollow(e.timeStamp / 1000) };
    handle.setPointerCapture(e.pointerId);
  }, { signal: events.signal });
  handle.addEventListener('dragstart', (e) => {
    if (active) e.preventDefault();
  }, { signal: events.signal });
  const finish = (e: PointerEvent) => {
    if (e.pointerId !== active?.id) return;
    const t = e.timeStamp / 1000;
    const cancelled = e.type !== 'pointerup';
    if (!cancelled) motion.follow(valueAt(e), t);
    cancel();
    release(motion.value, t, cancelled);
  };
  handle.ownerDocument.addEventListener('pointermove', (e) => {
    if (e.pointerId !== active?.id) return;
    if (e.pointerType && !e.buttons) finish(e);
    else motion.follow(valueAt(e), e.timeStamp / 1000);
  }, { signal: events.signal });
  handle.ownerDocument.addEventListener('pointerup', finish, { signal: events.signal });
  handle.ownerDocument.addEventListener('pointercancel', finish, { signal: events.signal });
  handle.addEventListener('lostpointercapture', finish, { signal: events.signal });
  return { cancel, destroy() { events.abort(); cancel(); motion.destroy(); } };
}

export function mountSnapPanel(root: HTMLElement): () => void {
  const panel = root.querySelector<HTMLElement>('[data-panel]')!;
  const open = root.querySelector<HTMLButtonElement>('[data-open]')!;
  const close = root.querySelector<HTMLButtonElement>('[data-close]')!;
  const handle = root.querySelector<HTMLElement>('[data-handle]')!;
  const events = new AbortController();
  const snaps = [0, 160, 320];
  let target = 320;
  panel.style.transform = 'translateY(320px)';
  const motion = createCompositorFollow({
    matchMedia: window.matchMedia.bind(window),
    spring: { mass: 1, stiffness: 170, damping: 26 },
    property: 'transform', from: target, to: target, target: panel,
    format: (y) => `translateY(${y}px)`,
    apply: (value) => { panel.style.transform = String(value); },
  });
  const present = (next: number) => {
    target = next;
    root.dataset.snap = String(next);
    open.setAttribute('aria-expanded', String(next < 320));
    if (next === 320 && panel.contains(document.activeElement)) open.focus();
    panel.inert = next === 320;
  };
  present(target);
  const input = pointerInput(handle, motion, 'clientY', (y) => Math.max(0, Math.min(320, y)),
    (value, t, cancelled) => {
      const next = cancelled ? target : snaps.reduce((a, b) => Math.abs(b - value) < Math.abs(a - value) ? b : a);
      present(next);
      motion.settle(next, t);
    });
  open.addEventListener('click', () => {
    input.cancel(); present(0); motion.retarget(0); close.focus();
  }, { signal: events.signal });
  close.addEventListener('click', () => {
    input.cancel(); open.focus(); present(320); motion.retarget(320);
  }, { signal: events.signal });
  return () => { events.abort(); input.destroy(); };
}

export function mountPagedCarousel(root: HTMLElement): () => void {
  const viewport = root.querySelector<HTMLElement>('[data-viewport]')!;
  const track = root.querySelector<HTMLElement>('[data-track]')!;
  const previous = root.querySelector<HTMLButtonElement>('[data-previous]')!;
  const next = root.querySelector<HTMLButtonElement>('[data-next]')!;
  const status = root.querySelector<HTMLElement>('[data-page-status]')!;
  const events = new AbortController();
  const width = viewport.clientWidth;
  const count = track.children.length;
  let page = 0;
  const bounded = (index: number) => Math.max(0, Math.min(count - 1, index));
  const motion = createCompositorFollow({
    matchMedia: window.matchMedia.bind(window),
    spring: { mass: 1, stiffness: 170, damping: 26 },
    property: 'transform', from: 0, to: 0, target: track,
    format: (x) => `translateX(${x}px)`,
    apply: (value) => { track.style.transform = String(value); },
  });
  const present = (index: number) => {
    page = bounded(index); root.dataset.page = String(page);
    status.textContent = `Страница ${page + 1} из ${count}`;
    previous.disabled = page === 0; next.disabled = page === count - 1;
  };
  present(0);
  const input = pointerInput(track, motion, 'clientX', (x) => Math.max(-(count - 1) * width, Math.min(0, x)),
    (value, t, cancelled) => {
      present(cancelled ? page : Math.round(-value / width));
      motion.settle(-page * width, t);
    });
  const go = (index: number) => { input.cancel(); present(index); motion.retarget(-page * width); };
  previous.addEventListener('click', () => go(page - 1), { signal: events.signal });
  next.addEventListener('click', () => go(page + 1), { signal: events.signal });
  return () => { events.abort(); input.destroy(); };
}
```
<!-- compositor-follow-recipes:end -->

</details>

Для переменных размеров и направления письма подойдут следующие примеры.

<a id="sheet-живая-фаза-и-автономныи-snap" name="sheet-живая-фаза-и-автономный-snap"></a>

## Панель с несколькими остановками

Задайте смещения по высоте в порядке возрастания. Чем быстрее бросок,
тем дальше может пролететь панель.

```typescript
const sheet = mountCompositorSheet(root, {
  snapPoints: [0, 120, 320],
});
sheet.select(1);
```

Добавьте в `[data-sheet-panel]` кнопку `[data-sheet-handle]` с
`touch-action: none`. Стрелки вверх и вниз выбирают соседнюю остановку,
Home и End — крайние. Дополнительные кнопки `[data-sheet-snap="0"]`,
`[data-sheet-snap="1"]` выбирают остановку по индексу.

Обновляйте подписи и `aria-expanded` в `onSelect(index)`. После изменения
высоты вызовите `sheet.resize(points)` с новыми смещениями. При удалении
панели `sheet.destroy()` восстановит исходный `transform` и вернёт фокус,
если он ещё внутри панели.

<details>
<summary>Код mountCompositorSheet</summary>

<!-- recipe:compositor-sheet -->
```typescript
import { CompositorSpring } from '@labpics/motion/compositor';
import { createDecay } from '@labpics/motion/decay';

export function mountCompositorSheet(root: HTMLElement, options: {
  snapPoints: readonly number[];
  motion?: 'auto' | 'none';
  onSelect?: (index: number) => void;
  requestFrame?: (callback: (time?: number) => void) => number;
}) {
  const panel = root.querySelector<HTMLElement>('[data-sheet-panel]');
  const handle = root.querySelector<HTMLButtonElement>('[data-sheet-handle]');
  if (!panel || !handle) throw new Error('Нужны panel и button handle');
  const check = (points: readonly number[]) => {
    const copy = [...points];
    if (!copy.length || copy.some((v, i) => !Number.isFinite(v) || (i > 0 && v <= copy[i - 1]!))) {
      throw new RangeError('Snap points должны быть конечными и строго возрастающими');
    }
    return copy;
  };
  let points = check(options.snapPoints), selected = 0, paused = false;
  let pointer: number | undefined, anchor = 0, coordinate = 0;
  let live: ReturnType<CompositorSpring['handoffToLive']> | undefined;
  const events = new AbortController();
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const quiet = () => options.motion === 'none' || reduced.matches;
  const originalTransform = panel.style.getPropertyValue('transform');
  const originalTransformPriority = panel.style.getPropertyPriority('transform');
  const focused = () => {
    let tree = root.getRootNode() as Document | ShadowRoot;
    let active = tree.activeElement;
    // Доступный предок может быть closed: ищем его через host, не shadowRoot.
    while (!active && 'host' in tree) {
      tree = tree.host.getRootNode() as Document | ShadowRoot;
      active = tree.activeElement;
    }
    active ??= root.ownerDocument.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active as HTMLElement | null;
  };
  const previousFocus = focused();
  const format = (value: number) => `translateY(${value}px)`;
  panel.style.transform = format(points[0]!);
  const motion = new CompositorSpring({
    spring: { mass: 1, stiffness: 240, damping: 28 },
    property: 'transform', from: points[0]!, to: points[0]!, target: panel,
    format, apply: value => { panel.style.transform = String(value); },
    matchMedia: () => ({ matches: quiet() }), requestFrame: options.requestFrame,
  });
  const bounded = (value: number) => Math.max(points[0]!, Math.min(points.at(-1)!, value));
  const releaseCapture = () => {
    const id = pointer; pointer = undefined;
    if (id !== undefined && handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  };
  const select = (index: number) => {
    if (events.signal.aborted) return;
    if (!Number.isInteger(index) || index < 0 || index >= points.length) throw new RangeError('Нет такого snap');
    releaseCapture(); live = undefined; selected = index;
    if (!paused) {
      if (quiet()) motion.handoffToLive(points[index]!).snapTo(points[index]!);
      else motion.handoffToCompositor(points[index]!);
    }
    const onSelect = options.onSelect;
    if (!events.signal.aborted && selected === index && onSelect != null) Reflect.apply(onSelect, options, [index]);
  };
  const follow = (event: PointerEvent) => {
    if (pointer !== event.pointerId || !live) return;
    coordinate = event.clientY;
    const goal = bounded(anchor + coordinate);
    if (quiet()) live.snapTo(goal); else live.setTarget(goal);
  };
  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (pointer !== event.pointerId || !live) return;
    if (!cancelled) follow(event);
    const rest = createDecay({ from: live.value, velocity: live.velocity }).rest;
    const next = cancelled ? selected : points.reduce((best, value, index) =>
      Math.abs(value - rest) < Math.abs(points[best]! - rest) ? index : best, 0);
    select(next);
  };
  handle.addEventListener('pointerdown', event => {
    if (paused || pointer !== undefined || !event.isPrimary || event.button !== 0) return;
    event.preventDefault(); handle.focus({ preventScroll: true });
    live = motion.handoffToLive();
    coordinate = event.clientY; anchor = live.value - coordinate; pointer = event.pointerId;
    handle.setPointerCapture(event.pointerId);
  }, { signal: events.signal });
  handle.addEventListener('pointermove', event => {
    if (event.pointerType && !event.buttons) finish(event, true);
    else follow(event);
  }, { signal: events.signal });
  handle.addEventListener('pointerup', event => finish(event, false), { signal: events.signal });
  handle.addEventListener('pointercancel', event => finish(event, true), { signal: events.signal });
  handle.addEventListener('lostpointercapture', event => finish(event, true), { signal: events.signal });
  handle.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? points.length - 1
      : event.key === 'ArrowUp' ? selected - 1 : event.key === 'ArrowDown' ? selected + 1 : undefined;
    if (next !== undefined) { event.preventDefault(); select(Math.max(0, Math.min(points.length - 1, next))); }
  }, { signal: events.signal });
  root.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-sheet-snap]');
    if (button && root.contains(button)) select(Number(button.dataset.sheetSnap));
  }, { signal: events.signal });
  reduced.addEventListener('change', () => {
    if (live && pointer !== undefined) live.snapTo(bounded(anchor + coordinate));
    else select(selected);
  }, { signal: events.signal });
  return {
    motion, select, get selected() { return selected; },
    resize(next: readonly number[]) {
      if (events.signal.aborted) return;
      points = check(next); selected = Math.min(selected, points.length - 1);
      if (pointer !== undefined && live) {
        anchor = live.value - coordinate;
        const goal = bounded(live.value);
        if (quiet()) live.snapTo(goal); else live.setTarget(goal);
      } else select(selected);
    },
    pause() { if (!events.signal.aborted) { releaseCapture(); paused = true; (live ?? motion.handoffToLive()).stop(); live = undefined; } },
    resume() { if (!events.signal.aborted) { paused = false; select(selected); } },
    destroy() {
      if (events.signal.aborted) return;
      events.abort(); releaseCapture(); live = undefined; motion.destroy();
      if (originalTransform) panel.style.setProperty('transform', originalTransform, originalTransformPriority);
      else panel.style.removeProperty('transform');
      let active: Element | null = focused();
      while (active && active !== root) active = active.parentElement ?? (active.getRootNode() as ShadowRoot).host ?? null;
      if (active && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    },
  };
}
```

</details>

<a id="pager-страницы-и-rtl-принадлежат-компоненту"></a>

## Карусель с поддержкой RTL

```typescript
const pager = mountCompositorPager(root);
pager.select(1);
```

- В `[data-pager-viewport]` с `overflow: hidden` добавьте ленту
  `[data-pager-track]` с `display: flex`. Её дочерние элементы
  `[data-page]` занимают по одной странице через `flex: 0 0 100%`.
- Задайте кнопке `[data-pager-handle]` стиль `touch-action: none`.
  Стрелки влево и вправо учитывают `direction`. Также работают Home, End,
  PageUp и PageDown.
- Кнопки `[data-page-index="0"]`, `[data-page-index="1"]` сразу выбирают страницу.
  В `onSelect(index)` обновляйте `aria-current` и доступность скрытых страниц.
- При изменении ширины, направления письма или числа страниц вызовите
  `pager.resize()`. При удалении — `pager.destroy()`.

<details>
<summary>Код mountCompositorPager</summary>

<!-- recipe:compositor-pager -->
```typescript
import { CompositorSpring } from '@labpics/motion/compositor';
import { createDecay } from '@labpics/motion/decay';

export function mountCompositorPager(root: HTMLElement, options: {
  motion?: 'auto' | 'none';
  onSelect?: (index: number) => void;
  requestFrame?: (callback: (time?: number) => void) => number;
} = {}) {
  const viewport = root.querySelector<HTMLElement>('[data-pager-viewport]');
  const track = root.querySelector<HTMLElement>('[data-pager-track]');
  const handle = root.querySelector<HTMLButtonElement>('[data-pager-handle]');
  if (!viewport || !track || !handle) throw new Error('Нужны viewport, track и button handle');
  const measure = () => {
    const width = viewport.clientWidth;
    const count = Array.from(track.children).filter(page => page.hasAttribute('data-page')).length;
    if (!Number.isFinite(width) || width <= 0 || count < 1) throw new RangeError('Pager должен быть видимым и иметь страницы');
    return { width, count, sign: getComputedStyle(viewport).direction === 'rtl' ? 1 : -1 };
  };
  let geometry = measure(), selected = 0, paused = false;
  let pointer: number | undefined, anchor = 0, coordinate = 0;
  let live: ReturnType<CompositorSpring['handoffToLive']> | undefined;
  const events = new AbortController();
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const quiet = () => options.motion === 'none' || reduced.matches;
  const originalTransform = track.style.getPropertyValue('transform');
  const originalTransformPriority = track.style.getPropertyPriority('transform');
  const focused = () => {
    let tree = root.getRootNode() as Document | ShadowRoot;
    let active = tree.activeElement;
    // Доступный предок может быть closed: ищем его через host, не shadowRoot.
    while (!active && 'host' in tree) {
      tree = tree.host.getRootNode() as Document | ShadowRoot;
      active = tree.activeElement;
    }
    active ??= root.ownerDocument.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active as HTMLElement | null;
  };
  const previousFocus = focused();
  const offset = (index: number) => geometry.sign * geometry.width * index;
  const bounded = (value: number) => Math.max(Math.min(0, offset(geometry.count - 1)),
    Math.min(Math.max(0, offset(geometry.count - 1)), value));
  const format = (value: number) => `translateX(${value}px)`;
  track.style.transform = format(0);
  const motion = new CompositorSpring({
    spring: { mass: 1, stiffness: 240, damping: 28 },
    property: 'transform', from: 0, to: 0, target: track,
    format, apply: value => { track.style.transform = String(value); },
    matchMedia: () => ({ matches: quiet() }), requestFrame: options.requestFrame,
  });
  const releaseCapture = () => {
    const id = pointer; pointer = undefined;
    if (id !== undefined && handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  };
  const select = (index: number) => {
    if (events.signal.aborted) return;
    if (!Number.isInteger(index) || index < 0 || index >= geometry.count) throw new RangeError('Нет такой страницы');
    releaseCapture(); live = undefined; selected = index;
    if (!paused) {
      if (quiet()) motion.handoffToLive(offset(index)).snapTo(offset(index));
      else motion.handoffToCompositor(offset(index));
    }
    const onSelect = options.onSelect;
    if (!events.signal.aborted && selected === index && onSelect != null) Reflect.apply(onSelect, options, [index]);
  };
  const follow = (event: PointerEvent) => {
    if (pointer !== event.pointerId || !live) return;
    coordinate = event.clientX;
    const goal = bounded(anchor + coordinate);
    if (quiet()) live.snapTo(goal); else live.setTarget(goal);
  };
  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (pointer !== event.pointerId || !live) return;
    if (!cancelled) follow(event);
    const rest = createDecay({ from: live.value, velocity: live.velocity }).rest;
    select(cancelled ? selected : Math.max(0, Math.min(geometry.count - 1,
      Math.round(rest / (geometry.sign * geometry.width)))));
  };
  handle.addEventListener('pointerdown', event => {
    if (paused || pointer !== undefined || !event.isPrimary || event.button !== 0) return;
    event.preventDefault(); handle.focus({ preventScroll: true });
    live = motion.handoffToLive();
    coordinate = event.clientX; anchor = live.value - coordinate; pointer = event.pointerId;
    handle.setPointerCapture(event.pointerId);
  }, { signal: events.signal });
  handle.addEventListener('pointermove', event => {
    if (event.pointerType && !event.buttons) finish(event, true);
    else follow(event);
  }, { signal: events.signal });
  handle.addEventListener('pointerup', event => finish(event, false), { signal: events.signal });
  handle.addEventListener('pointercancel', event => finish(event, true), { signal: events.signal });
  handle.addEventListener('lostpointercapture', event => finish(event, true), { signal: events.signal });
  handle.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.key === 'ArrowRight' ? -geometry.sign : event.key === 'ArrowLeft' ? geometry.sign
      : event.key === 'PageDown' ? 1 : event.key === 'PageUp' ? -1 : undefined;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? geometry.count - 1
      : step === undefined ? undefined : selected + step;
    if (next !== undefined) { event.preventDefault(); select(Math.max(0, Math.min(geometry.count - 1, next))); }
  }, { signal: events.signal });
  root.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-page-index]');
    if (button && root.contains(button)) select(Number(button.dataset.pageIndex));
  }, { signal: events.signal });
  reduced.addEventListener('change', () => {
    if (live && pointer !== undefined) live.snapTo(bounded(anchor + coordinate));
    else select(selected);
  }, { signal: events.signal });
  return {
    motion, select, get selected() { return selected; },
    resize() {
      if (events.signal.aborted) return;
      geometry = measure(); selected = Math.min(selected, geometry.count - 1);
      if (pointer !== undefined && live) {
        anchor = live.value - coordinate;
        const goal = bounded(live.value);
        if (quiet()) live.snapTo(goal); else live.setTarget(goal);
      } else select(selected);
    },
    pause() { if (!events.signal.aborted) { releaseCapture(); paused = true; (live ?? motion.handoffToLive()).stop(); live = undefined; } },
    resume() { if (!events.signal.aborted) { paused = false; select(selected); } },
    destroy() {
      if (events.signal.aborted) return;
      events.abort(); releaseCapture(); live = undefined; motion.destroy();
      if (originalTransform) track.style.setProperty('transform', originalTransform, originalTransformPriority);
      else track.style.removeProperty('transform');
      let active: Element | null = focused();
      while (active && active !== root) active = active.parentElement ?? (active.getRootNode() as ShadowRoot).host ?? null;
      if (active && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    },
  };
}
```

</details>

## Перестановка списка или сетки

Перетаскивайте карточки за ручку или используйте кнопки «Раньше» и «Позже».
С клавиатуры выберите карточку пробелом, переместите стрелками, завершите
перенос через Enter или Escape.

```typescript
const dispose = mountReorder(
  document.getElementById('tasks')!,
  document.getElementById('sort-status')!,
);
```

Каждому `li` нужен уникальный `data-key`. Измеряйте позиции `li`,
а двигайте вложенные `.reorder-card`. Тогда можно менять порядок снова,
пока карточки ещё в пути. Для сетки задайте `display: grid` у списка.
`touch-action: none` нужен только на ручке.

<details>
<summary>Разметка списка</summary>

```html
<p id="sort-help">Выберите задачу пробелом, переместите стрелками, завершите перенос через Enter или Escape.
  Также доступны кнопки «Раньше» и «Позже».</p>
<ul id="tasks" aria-label="Порядок задач" aria-describedby="sort-help">
  <li data-key="design"><div class="reorder-card">
    <button type="button" data-grip aria-pressed="false" style="touch-action:none">Дизайн</button>
    <button type="button" data-move="previous" aria-label="Дизайн: раньше">Раньше</button>
    <button type="button" data-move="next" aria-label="Дизайн: позже">Позже</button>
  </div></li>
  <li data-key="build"><div class="reorder-card">
    <button type="button" data-grip aria-pressed="false" style="touch-action:none">Разработка</button>
    <button type="button" data-move="previous" aria-label="Разработка: раньше">Раньше</button>
    <button type="button" data-move="next" aria-label="Разработка: позже">Позже</button>
  </div></li>
</ul>
<p id="sort-status" role="status" aria-live="polite" aria-atomic="true"></p>
```

</details>

<details>
<summary>Код mountReorder</summary>

<!-- reorder-component-recipe:start -->
```typescript
import { createReorder, type ReorderSession, type ReorderStep } from '@labpics/motion/behaviors/reorder';
import { createPan } from '@labpics/motion/gestures';
import { createDomProjection } from '@labpics/motion/projection';

export function mountReorder(root: HTMLElement, status: HTMLElement): () => void {
  const win = root.ownerDocument.defaultView!;
  const slots = new Map(Array.from(root.children, node => [(node as HTMLElement).dataset.key!, node as HTMLElement]));
  const cards = Array.from(slots.values(), node => node.querySelector<HTMLElement>('.reorder-card')!);
  let keys = Array.from(slots.keys());
  let disposed = false, dirty = false;
  let session: ReorderSession | undefined;
  let pointer: number | undefined;
  let startX = 0, startY = 0;
  const media = win.matchMedia('(prefers-reduced-motion: reduce)');
  const projection = createDomProjection({ radius: false, matchMedia: () => media });
  const measure = () => keys.map(key => ({ key, rect: slots.get(key)!.getBoundingClientRect() }));
  const announce = (key: string) => {
    const label = slots.get(key)!.querySelector('[data-grip]')!.textContent;
    status.textContent = `${label}: ${keys.indexOf(key) + 1} из ${keys.length}`;
  };
  const state = createReorder({
    items: measure(), direction: win.getComputedStyle(root).direction === 'rtl' ? 'rtl' : 'ltr',
    onReorder(next, proposal) {
      if (!state.isCurrent(proposal)) return;
      const focused = root.ownerDocument.activeElement as HTMLElement | null;
      projection.capture(cards);
      keys = [...next];
      root.append(...keys.map(key => slots.get(key)!));
      state.update(measure()); dirty = false;
      projection.play();
      focused?.focus({ preventScroll: true });
      announce(proposal.key);
    },
  });
  const markDirty = () => { dirty = true; };
  const refresh = () => { if (dirty) { state.update(measure()); dirty = false; } };
  function finish(): void {
    const captured = pointer; pointer = undefined;
    session?.end(); session = undefined;
    for (const node of slots.values()) node.querySelector('[data-grip]')!.setAttribute('aria-pressed', 'false');
    if (captured !== undefined && root.hasPointerCapture(captured)) root.releasePointerCapture(captured);
  }
  const pan = createPan({
    threshold: 4,
    onPan(event) { refresh(); session?.move({ x: startX + event.dx, y: startY + event.dy }); },
    onPanEnd: finish,
  });
  const point = (e: PointerEvent) => ({ x: e.clientX, y: e.clientY, t: e.timeStamp / 1000 });
  const slotFor = (e: Event) => {
    const node = (e.target as Element).closest<HTMLElement>('[data-key]');
    return node?.parentElement === root ? node : undefined;
  };
  const listeners = new AbortController();
  const listen = <E extends Event>(type: string, handler: (e: E) => void) => {
    root.addEventListener(type, ((e: E) => {
      if (disposed) return;
      try { handler(e); } catch (error) { cleanup(); throw error; }
    }) as EventListener, { signal: listeners.signal });
  };
  listen<PointerEvent>('pointerdown', e => {
    const node = slotFor(e);
    if (!node || !(e.target as Element).closest('[data-grip]') || e.button !== 0 || pointer !== undefined) return;
    finish(); state.update(measure()); dirty = false;
    session = state.start(node.dataset.key!);
    if (!session) return;
    e.preventDefault();
    const r = node.getBoundingClientRect(); startX = r.x + r.width / 2; startY = r.y + r.height / 2;
    pointer = e.pointerId; root.setPointerCapture(pointer); pan.pointerDown(point(e));
    node.querySelector<HTMLElement>('[data-grip]')!.focus({ preventScroll: true });
    node.querySelector('[data-grip]')!.setAttribute('aria-pressed', 'true');
  });
  listen<PointerEvent>('pointermove', e => {
    if (e.pointerId !== pointer) return;
    if (e.pointerType && !e.buttons) cancelPointer(e);
    else pan.pointerMove(point(e));
  });
  listen<PointerEvent>('pointerup', e => { if (e.pointerId === pointer) { pan.pointerUp(point(e)); finish(); } });
  const cancelPointer = (e: PointerEvent) => { if (e.pointerId === pointer) { pan.pointerCancel(); finish(); } };
  listen('pointercancel', cancelPointer); listen('lostpointercapture', cancelPointer);
  const directions: Record<string, ReorderStep> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'first', End: 'last' };
  listen<KeyboardEvent>('keydown', e => {
    const node = slotFor(e);
    if (!node || !(e.target as Element).matches('[data-grip]') || pointer !== undefined) return;
    if (session?.active && state.activeKey !== node.dataset.key) finish();
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault(); if (e.repeat) return;
      if (session?.active) finish();
      else {
        state.update(measure()); dirty = false; session = state.start(node.dataset.key!);
        node.querySelector('[data-grip]')!.setAttribute('aria-pressed', String(!!session));
        announce(node.dataset.key!);
      }
    } else if (e.key === 'Escape') { e.preventDefault(); finish(); }
    else if (session?.active && directions[e.key]) { e.preventDefault(); refresh(); session.step(directions[e.key]!); }
  });
  listen<MouseEvent>('click', e => {
    const node = slotFor(e), button = (e.target as Element).closest<HTMLElement>('[data-move]');
    if (!node || !button || !node.contains(button)) return;
    const action = button.dataset.move;
    if (action !== 'previous' && action !== 'next') return;
    button.focus({ preventScroll: true });
    pan.pointerCancel(); finish(); state.update(measure()); dirty = false;
    session = state.start(node.dataset.key!); session?.step(action); finish();
  });
  const resize = new ResizeObserver(markDirty); resize.observe(root);
  for (const node of slots.values()) resize.observe(node);
  win.addEventListener('scroll', markDirty, { capture: true, signal: listeners.signal });
  const reduced = () => { if (media.matches) projection.cancel(); };
  media.addEventListener('change', reduced);
  function cleanup(): void {
    if (disposed) return;
    disposed = true; listeners.abort(); resize.disconnect(); media.removeEventListener('change', reduced);
    pan.pointerCancel(); finish(); state.destroy(); projection.cancel();
  }
  return cleanup;
}
```
<!-- reorder-component-recipe:end -->

</details>

Если список пополнился или из него удалили элемент, вызовите `dispose()`
и подключите список заново. Для асинхронного сохранения порядка см.
[`isCurrent`](api.md#управляемая-перестановка-behaviorsreorder).

## Преобразование значений

```typescript
import {
  mapRange, interpolate, clamp, wrap, pipe,
} from '@labpics/motion/utils';

mapRange(0, 100, 0, 1, 50);   // 0.5
const fade = interpolate([0, 100, 200], [0, 1, 0]);
fade(50);   // 0.5
const hue = wrap(0, 360);
hue(370);      // 10
const toProgress = pipe(clamp(0, 300), x => x / 300);
toProgress(600);         // 1
```
