# Как уменьшить сборку с Vite

Если параметры анимации известны заранее, Vite может вычислить кривую
пружины при сборке. В браузер попадут готовые значения.

Добавьте плагин в `vite.config.ts`.

```ts
import { motionCompiler } from '@labpics/motion/compiler/vite'

export default { plugins: [motionCompiler()] }
```

## Что можно вычислить заранее

Для `@labpics/motion/native` задайте свойства и параметры прямо в вызове.
Плагин подготовит кадр и кривую, а браузер при запуске проверит, выбрал ли
пользователь уменьшенное движение.

<!-- compiler-native-recipe -->
```typescript
import { animate } from '@labpics/motion/native';
export function play(el) { return animate(el, { opacity: 0.5 }); }
```

Несколько свойств попадут в один кадр. Например, чтобы сдвинуть и повернуть карточку:

```ts
import { animate } from '@labpics/motion/native'

export function enter(card: Element) {
  return animate(card, {
    translate: '120px 0', scale: 1.04, rotate: -8, opacity: 1,
  }, { spring: { mass: 1, stiffness: 220, damping: 19 } })
}
```

Вместо пружины можно указать `{ duration: 220, ease: 'ease-out' }`.
`delay`, `stagger`, явный `reducedMotion`, переменные и spread оставляют вызов
в приложении без изменений. Большая кривая или много разных пружин могут
весить больше самого расчёта — сравните итоговую сборку с плагином и без него.

Для [расширения панели](future-layout.md) задайте обе ширины числами.
Если нужна только анимация, вызовите `animate` отдельной строкой.

```js
import { animate } from '@labpics/motion/animate'

export function expand(panel) {
  animate(panel, { width: [240, 360] }, { layout: 'project' })
}
```

Если ширина зависит от данных, нужен `onFrame` или вы сохраняете результат
этого вызова, плагин оставит расчёт браузеру. Вызовы из корневого
`@labpics/motion` работают как обычно.

## Диагностика

Если размер сборки не изменился, проверьте, откуда импортирован `animate`
и не вычисляются ли параметры во время работы приложения. Один вызов
с переменным значением может оставить в сборке весь код расчёта пружины.
