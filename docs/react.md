# React: движение без рендера на каждом кадре

Для React 18 и новее. Если меняется только внешний вид, передайте `ref` элементу. React задаёт цель, пружина пишет промежуточные значения прямо в CSS.

```tsx
import { useMotionStyle } from '@labpics/motion/react';

export function Progress({ fraction }: { fraction: number }) {
  const ref = useMotionStyle({
    target: fraction, from: 0, property: 'transform', template: 'scaleX({v})',
    spring: { response: 320, clamp: true },
  });
  return (
    <div role="progressbar" aria-label="Загрузка" aria-valuenow={fraction * 100}>
      <div ref={ref} style={{ transformOrigin: 'left', background: 'currentColor', height: 4 }} />
    </div>
  );
}
```

Передавайте `fraction` от 0 до 1. Доступное значение прогресса меняется вместе с данными, а не вслед за пружиной. Не задавайте управляемое свойство ещё и через `style`. Без `from` элемент сразу получает первую цель. Новая цель в полёте сохраняет скорость.

Если промежуточное число нужно **в JSX**, используйте `const x = useSpring(target)` и выводите, например, `{x.toFixed(1)}`. Этот вариант намеренно вызывает рендер при изменении числа.

## Одна пружина для нескольких эффектов

```tsx
import { usePresence, useSpringValue, useStyle, useTransform } from '@labpics/motion/react';

export function Notice({ open }: { open: boolean }) {
  const progress = useSpringValue({ target: Number(open), from: 0 });
  const offset = useTransform(progress, p => (1 - p) * 16);
  const slide = useStyle(offset, 'transform', 'translateY({v}px)');
  const fade = useStyle(progress);
  const mounted = usePresence(open, progress);
  return mounted ? <div ref={slide}><span ref={fade}>Сохранено</span></div> : null;
}
```

Оставьте сам `Notice` в дереве и переключайте `open`. `usePresence` ждёт успешного завершения выхода, а при повторном открытии сохраняет узел. Передавайте ему пружину, которую ведёт `useSpringValue`, не останавливайте её вручную. При уменьшенном движении выход не ждёт кадров.

- `useStyle(source, property?, template?)` по умолчанию пишет `opacity`. Работает также с `value()` из `@labpics/motion`. Внешний источник остаётся вашим. Для нескольких свойств на одном узле можно записывать `--progress` и использовать `var(--progress)` в CSS.
- `useTransform(source, map)` преобразует число без отдельной анимации. `useVelocity(spring)` читает скорость пружины в единицах в секунду. Обе функции возвращают сигнал с `.value` и `.onChange(callback)`, а не состояние React. Подписка сразу передаёт текущее значение и возвращает функцию отписки.
- Для прямого управления из событий есть `useMotionValue(initial, spring?, requestFrame?)`: `setTarget(n)` запускает пружину, `snapTo(n)` ставит значение сразу. Выбор между ними в ручном режиме за вами.

## Общие настройки

```tsx
import { MotionConfig } from '@labpics/motion/react';

export function Transitions({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig spring={{ response: 360, bounce: 0.1 }} reducedMotion="system">
      {children}
    </MotionConfig>
  );
}
```

Вложенный `MotionConfig` наследует пропущенные параметры, включая `requestFrame` и `matchMedia`. Локальная `spring` заменяет модель целиком. `reducedMotion` принимает `system` (по умолчанию), `always` и `never`. `useSpring`, `useSpringValue` и `useMotionStyle` сами реагируют на смену предпочтения, даже во время полёта. Для собственного интерфейса читайте `useReducedMotion()`. При SSR и начальной гидратации системное значение равно `false`, затем React читает настройку устройства. Записи через ref начинаются только на клиенте.

## Жесты и перестановка

Подключайте нужную функцию отдельно: импорт React-адаптера сам по себе не загружает жесты и проекцию.

```tsx
import { useCallback, useState } from 'react';
import { bindPointer } from '@labpics/motion';
import { createDomProjection } from '@labpics/motion/projection';
import { useMotionRef, useProjection } from '@labpics/motion/react';

export function Tile() {
  const [right, setRight] = useState(false);
  const [projector] = useState(() => createDomProjection());
  const capture = useProjection(projector);
  const attach = useCallback((node: HTMLElement) => {
    let start = 0;
    const reset = () => { node.style.translate = ''; };
    return bindPointer(node, {
      axis: 'x',
      pointerDown({ x }) { start = x; },
      pointerMove({ x }) { node.style.translate = `${x - start}px`; },
      pointerUp: reset,
      pointerCancel: reset,
    });
  }, []);
  const ref = useMotionRef(attach);
  return <button ref={ref} style={{ marginLeft: right ? 120 : 0 }} onClick={event => {
    capture([event.currentTarget]);
    setRight(!right);
  }}>Переместить</button>;
}
```

`useMotionRef` освобождает ресурс при смене узла или функции подключения. Возвращайте из неё функцию очистки или объект с `dispose`, `stop` либо `cancel`. Стабильная функция не прервёт захват указателя при постороннем рендере.

`capture` снимет размеры перед изменением состояния. На следующем коммите этого компонента `useProjection` запустит [проекцию](projection.md), при размонтировании — отменит её. Вызывайте `capture` непосредственно перед синхронным обновлением, без отложенного перехода. Настройки внешнего проектора передавайте в `createDomProjection`.
