# Lab Motion

Анимации для веб-интерфейсов на JavaScript и TypeScript без зависимостей.

Элементу можно задать новую цель прямо в движении. Пружина подхватит
его текущее положение и скорость. Если компонент снова передаст ту же
цель с теми же настройками, анимация продолжится без перезапуска.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.png">
  <img src="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.gif" alt="Подсветка переключателя периода разворачивается на пути к кнопке «Год» и останавливается под кнопкой «Неделя».">
</picture>

## Подсветка выбранного периода

Пока подсветка едет к кнопке «Год», вы нажимаете «Неделя».
Она разворачивается на ходу и подстраивается под ширину новой кнопки.

```sh
pnpm add @labpics/motion
```

При выборе периода передайте в `highlight` элемент подсветки и выбранную кнопку.

```js
import { animate } from '@labpics/motion'

function highlight(indicator, button) {
  animate(indicator, {
    x: button.offsetLeft,
    width: button.offsetWidth,
  })
}
```

Поместите кнопки и подсветку в общий контейнер с `position: relative`.
Расположите подсветку за кнопками и задайте ей `position: absolute`,
`left: 0` и `box-sizing: border-box`.

Сравнивать новый выбор с предыдущим и отменять переход вручную не нужно.
Если в системе включено уменьшение движения, подсветка сразу займёт своё место.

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
