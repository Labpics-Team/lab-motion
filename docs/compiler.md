# Как уменьшить сборку с Vite

Если параметры анимации известны заранее, Vite может вычислить кривую
пружины при сборке. В браузер попадут готовые значения.

Добавьте плагин в `vite.config.ts`.

```ts
import { motionCompiler } from '@labpics/motion/compiler/vite'

export default { plugins: [motionCompiler()] }
```

## Что можно вычислить заранее

В этом примере непрозрачность задана числом прямо в вызове. Других свойств
и параметров нет, поэтому плагин может подготовить кривую заранее.

<!-- compiler-native-recipe -->
```typescript
import { animate } from '@labpics/motion/native';
export function play(el) { return animate(el, { opacity: 0.5 }); }
```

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
