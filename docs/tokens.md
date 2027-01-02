# Пресеты движения

`@labpics/motion/tokens` предоставляет необязательные именованные длительности,
кривые и пружины. Их значения принадлежат пакету и сохраняются между patch-релизами.
Дизайн-система владеет своими ролями и настройками независимо от этого словаря.

## Использование

```typescript
import { animate } from '@labpics/motion';
import { duration, spring, distanceScale } from '@labpics/motion/tokens';

animate('.panel', { x: 0 }, { spring: spring.smooth });
animate('.label', { opacity: 1 }, { duration: duration.fast });
distanceScale(200); // 200 мс в стандартной полосе 0–400 px
```

Для собственной темы передайте обычные опции. Их можно хранить рядом с компонентом
или преобразовать из токенов приложения; регистрация темы в движке не требуется.

```typescript
import { animate, type MotionOptions } from '@labpics/motion';

const panelTransition = {
  spring: { mass: 1, stiffness: 280, damping: 32 },
} satisfies MotionOptions;

animate('.panel', { y: 0 }, panelTransition);
```

Создавайте отдельные объекты для настройки пресетов. Изменение публичного
пружинного пресета не меняет defaults ядра; явные опции относятся к своему вызову.

```typescript
import { spring } from '@labpics/motion/tokens';

const compactPanel = { ...spring.smooth, damping: 40 };
```

## Численные параметры

Для `animate` из корня пакета используйте `spring: { response: 360, bounce: 0.2 }`.
`response` задаёт период в **миллисекундах**. Время остановки зависит от затухания.
Чтобы получить его вместе с кривой для CSS, используйте [`springCSS`](compositor.md#пружина-для-css-и-web-animations).

Для расчёта физических параметров задайте период в **секундах** первым аргументом
`springFromDurationBounce` или полем `duration` в `fromBounce`. Поле `response` в
`fromBounce` принимает **миллисекунды**.

| Вызов | Когда подходит |
| --- | --- |
| `springFromDurationBounce(0.36, 0.2)` из `@labpics/motion/tokens` | Масса равна 1, `bounce` от 0 включительно до 1 не включительно |
| `fromBounce({ response: 360, bounce: 0.2 })` или `fromBounce({ duration: 0.36, bounce: 0.2 })` из `@labpics/motion/spring` | Можно задать `mass` и использовать `bounce` от −1 до 1 включительно. При `1` колебания не затухают |

Здесь обе функции дают одинаковую пружину. При `mass = 1` и периоде `T`
получаем `ω₀ = 2π / T`, `stiffness = ω₀²`, `damping = 2(1 − bounce)ω₀`.

Для одной и той же кривой передайте `ease: easing.standard.fn` в `animate`,
а `easing.standard.css` — в CSS или `element.animate()`. `staggerGap` задаёт
задержки в миллисекундах.
