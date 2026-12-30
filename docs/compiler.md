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
Для группы карточек добавьте `delay: 40, stagger: 20` в тот же объект опций:
первая начнёт через 40 мс, вторая через 60 мс. В режиме уменьшенного движения
вся группа сразу получит конечный кадр. Явный `reducedMotion: true` или `false`
имеет приоритет над системной настройкой.

Переменные в свойствах или опциях и spread оставляют вызов без изменений.
Большая кривая или много разных пружин могут
весить больше самого расчёта — сравните итоговую сборку с плагином и без него.

### Несколько ключевых кадров

Если вы сами запускаете `element.animate`, передайте треки прямо в `presetToWaapi`.
Vite подставит результат этой функции как данные. Браузеру не придётся вычислять
промежуточные кадры или загружать код пресетов.

```js
import { presetToWaapi } from '@labpics/motion/presets'

export function flash(card) {
  const { keyframes, timing } = presetToWaapi({
    duration: 0.8, // у пресетов длительность в секундах
    tracks: [
      { property: 'x', values: [0, 120, -40, 0], times: [0, 0.25, 0.75, 1] },
      { property: 'opacity', values: [0, 1, 1, 0] },
    ],
  })
  return card.animate(keyframes, timing)
}
```

Такой вызов возвращает обычную браузерную `Animation`. Плагин не подменяет
контроллеры `animate` этим способом. Переменные, функции плавности и невалидные
пресеты остаются в приложении: код может перехватить ошибку как раньше.

### Изменение ширины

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
