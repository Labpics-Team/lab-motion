# Начало работы

Примеры для **0.7.0**. Узнать установленную версию можно через `pnpm list @labpics/motion`.
Для предыдущего выпуска откройте [руководство 0.6.0](https://github.com/Labpics-Team/lab-motion/blob/v0.6.0/docs/getting-started.md).

```sh
pnpm add @labpics/motion@0.7.0
```

## Смените цель на ходу

Сохраните этот блок как `period.html` и откройте в браузере с доступом к сети.
Нажмите «Год» и сразу «Неделя». Подсветка развернётся на ходу.
При включённом уменьшении движения она сразу встанет под выбранной кнопкой.

```html
<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Выбор периода</title>
<style>
  .period { position: relative; display: inline-flex }
  button { font: 16px system-ui; padding: 14px; background: none; border: 0; cursor: pointer }
  button[aria-pressed=true] { color: #005dcc }
  .period span { position: absolute; bottom: 0; left: 0; height: 3px; background: #005dcc }
</style>
<div class="period" role="group" aria-label="Период">
  <span aria-hidden="true"></span>
  <button type="button">День</button>
  <button type="button">Неделя</button>
  <button type="button">Год</button>
</div>
<script type="module">
  import { animate } from 'https://cdn.jsdelivr.net/npm/@labpics/motion@0.7.0/dist/motion/index.js'

  const row = document.querySelector('.period')
  const indicator = row.querySelector('span')
  const buttons = row.querySelectorAll('button')
  function select(button) {
    for (const item of buttons) item.setAttribute('aria-pressed', String(item === button))
    animate(indicator, { x: button.offsetLeft, width: button.offsetWidth }, {
      spring: { response: 420, bounce: 0.2 },
    })
  }
  for (const button of buttons) button.onclick = () => select(button)
  select(buttons[0])
</script>
</html>
```

В проекте со сборщиком замените импорт на `import { animate } from '@labpics/motion'`.
`response` задаёт период пружины в миллисекундах, `bounce` — силу отскока.
Чтобы изменить только ширину подсветки, передайте `width` без `x`.
Подсветка продолжит ехать к прежней точке.

## Покажите список

Добавьте класс `card` карточкам и вызовите `reveal`, когда они окажутся на странице.

```js
import { reveal } from '@labpics/motion'

reveal('.card', { stagger: 35 })
```

Карточки появляются с интервалом 35 мс. Пружина поднимает каждую на 12 пикселей
до её места в сетке. Позиция и прозрачность в конце движения берутся из CSS.

Если в системе включено уменьшение движения, карточки появляются сразу.

## Компонент и очистка

Чтобы несколько экземпляров компонента работали независимо, ограничьте
селекторы корневым элементом каждого экземпляра.

```html
<section>
  <button type="button" data-replay>Повторить</button>
  <div class="item">Карточка</div>
</section>
```

<!-- motion-component-example -->
```typescript
import { scope } from '@labpics/motion';

export function mountMotion(root: HTMLElement) {
  const motion = scope(root, { duration: 180, ease: 'ease-out' });
  motion.animate('.item', { opacity: [0, 1], y: [8, 0] }, { stagger: 25 });
  motion.on('[data-replay]', 'click', () => {
    motion.animate('.item', { x: [0, -4, 4, 0] }, { duration: 240 });
  });
  return () => motion.dispose();
}
```

При монтировании передайте секцию в `mountMotion`. При удалении вызовите
возвращённую функцию. Она остановит движение и снимет обработчики.

[Примеры на React и Solid](recipes.md#анимации-принадлежащие-компоненту)
· [Вернуть исчезающее уведомление](recipes.md#вернуть-уведомление)
· [Полный API](api.md)
