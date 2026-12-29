# Пресеты движения

Чтобы несколько компонентов двигались одинаково, передайте им одну из готовых
пружин или длительностей из `@labpics/motion/tokens`. Значения пресетов
сохраняются между patch-релизами.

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

Чтобы изменить затухание только у одной панели, скопируйте пресет.
Сами пресеты не меняют настройки движка по умолчанию.

```typescript
import { spring } from '@labpics/motion/tokens';

const compactPanel = { ...spring.smooth, damping: 40 };
```

## Численные параметры

`springFromDurationBounce(durationS, bounce)` принимает период в **секундах**
и коэффициент `bounce` от 0 включительно до 1 не включительно. Оба значения
должны быть конечными, а период — положительным. При `mass = 1` получаем
`ω₀ = 2π / durationS`, `stiffness = ω₀²`, `damping = 2(1 − bounce)ω₀`.
Период не задаёт момент остановки: он зависит от затухания и точности расчёта.
`staggerGap` задаёт задержки в **миллисекундах**.

Для одной и той же кривой передайте `ease: easing.standard.fn` в `animate`,
а `easing.standard.css` — в CSS или `element.animate()`. Вместо функции
`animate` также принимает [имя кривой или четыре координаты Безье](api.md).

Движок не импортирует словарь пресетов. В репозитории `pnpm size` показывает
размер `./tokens` и примеров импорта после сборки и сжатия.
