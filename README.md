# Lab Motion

Анимации для веб-интерфейсов на JavaScript и TypeScript без зависимостей.

Передавайте положение и размер одним вызовом. Если изменилась только
ширина, элемент продолжит движение к прежней точке без перезапуска.
Через `await` вы узнаете, завершился переход или его прервали.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.png">
  <img src="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.gif" alt="Подсветка переключателя периода разворачивается на пути к кнопке «Год» и останавливается под кнопкой «Неделя».">
</picture>

## Подсветка выбранного периода

Пока подсветка едет к кнопке «Год», вы нажимаете «Неделя».
Подсветка разворачивается на ходу. Пружина учитывает её положение и
скорость в момент нажатия.

```sh
pnpm add @labpics/motion
```

Вызывайте `highlight` при выборе периода и при изменении размеров кнопок.

```js
import { animate } from '@labpics/motion'

function highlight(indicator, button) {
  return animate(indicator, {
    x: button.offsetLeft,
    width: button.offsetWidth,
  }).finished
}
```

В момент выбора «Недели» вызов `highlight` для «Года» завершится
с результатом `{ status: 'stopped' }`. Когда подсветка доедет до «Недели»,
второй вызов вернёт `{ status: 'finished' }`.

Если кнопка стала шире, а её левый край остался на месте, вызовите
`highlight` ещё раз. Подсветка растянется, сохранив прежнюю траекторию.
Сравнивать размеры вручную не придётся.

Разместите подсветку за кнопками в общем контейнере с `position: relative`.
Для подсветки задайте `position: absolute`, `left: 0` и `box-sizing: border-box`.
При включённом в системе уменьшении движения она сразу займёт своё место.

## Как вернуть уведомление, пока оно исчезает

Таймер вызвал `dismiss`. Если пользователь наведёт курсор во время
анимации, вызовите `keep`. Уведомление вернётся, а `dismiss` получит
`stopped` и оставит его на странице.

```js
import { animate } from '@labpics/motion'

async function dismiss(notice) {
  const { status } = await animate(notice, { opacity: 0, y: 12 }).finished
  if (status === 'finished') notice.remove()
}

function keep(notice) {
  animate(notice, { opacity: 1, y: 0 })
}
```

## Что ещё можно сделать

- [Снова открыть диалог, пока он закрывается](docs/recipes.md#диалог-с-прерываемым-закрытием)
- [Перетаскивать карточки с инерцией](docs/recipes.md#drag-с-инерцией)
- [Плавно переставить элементы списка или сетки](docs/recipes.md#перестановка-списка-или-сетки)
- [Связать несколько движений одной временной шкалой](docs/getting-started.md#раскладка-и-последовательности)
- [Остановить анимации и снять обработчики при удалении компонента](docs/getting-started.md#компонент-и-очистка)
- [Подключить анимации в React и Solid](docs/recipes.md#анимации-принадлежащие-компоненту)

[Справочник API](docs/api.md) и [переход с предыдущих версий](docs/migration.md).

Для браузера нужны ES2022 и `WeakRef`, для сервера — Node.js 22 или новее.
[Пакет](https://www.npmjs.com/package/@labpics/motion) поддерживает ESM и CommonJS и включает типы TypeScript.

[MIT](LICENSE) · [Сообщить об уязвимости](https://github.com/Labpics-Team/lab-motion/blob/main/SECURITY.md)
