# Начало работы

```sh
pnpm add @labpics/motion
```

## Покажите список

Добавьте класс `card` карточкам и вызовите `reveal`, когда они окажутся на странице.

```js
import { reveal } from '@labpics/motion'

reveal('.card', { stagger: 35 })
```

Карточки появляются с интервалом 35 мс. Пружина поднимает каждую на 12 пикселей
до её места в сетке. Позиция и прозрачность в конце движения берутся из CSS.
Этот пример добавляет к сборке **меньше 1 КБ gzip**.

## Смените цель на ходу

Подсветка переезжает под выбранную кнопку. Попробуйте несколько быстрых нажатий.
Повторный вызов `animate` подхватывает движение с текущей скоростью.

```html
<div class="period" style="position:relative;display:inline-flex">
  <span aria-hidden="true" style="position:absolute;bottom:0;left:0;height:2px;background:currentColor"></span>
  <button type="button">День</button>
  <button type="button">Неделя</button>
  <button type="button">Год</button>
</div>
```

```js
import { animate } from '@labpics/motion'

const row = document.querySelector('.period')
const indicator = row.querySelector('span')
for (const button of row.querySelectorAll('button')) {
  button.onclick = () => animate(indicator, {
    x: button.offsetLeft,
    width: button.offsetWidth,
  })
}
row.querySelector('button').click()
```

Если во время движения изменится только ширина кнопки, передайте новую
ширину. Подсветка продолжит ехать к прежней точке.

## Потяните панель

Потяните за обложку в нижней части плеера. Она вырастет, пока панель
поднимается. Попробуйте ухватить её за самый край и развернуть движение
на полпути. Край останется под пальцем.

```html
<div style="height:200px;overflow:hidden">
  <section id="sheet" style="height:200px;translate:0 156px;background:#232222">
    <button type="button" aria-label="Плеер" aria-expanded="false"
            style="display:block;position:relative;width:100%;height:100%;border:0;background:none">
      <span style="position:absolute;left:8px;top:8px;width:144px;height:144px;
        transform-origin:top left;scale:.2;border-radius:12px;
        background:radial-gradient(circle,#ffdb86 38%,#ff633b 39%)"></span>
    </button>
  </section>
</div>
```

```js
import { snap } from '@labpics/motion'

const panel = document.querySelector('#sheet')
const handle = panel.querySelector('button')
const cover = handle.querySelector('span')

const player = snap(handle, [
  [panel, { y: [156, 0] }],
  [cover, { scale: [0.2, 1] }],
], {
  onChange(open) {
    handle.setAttribute('aria-expanded', String(Boolean(open)))
  },
})
```

Нажатие на кнопку и клавиши Enter или Пробел тоже переключают плеер.
Чтобы свернуть его из кода, вызовите `player.to(0)`. При удалении
компонента вызовите `player.dispose()`.

Если в системе включено уменьшение движения, карточки появляются сразу,
а панель следует за пальцем и занимает конечное положение при отпускании.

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
