# Начало работы

```sh
pnpm add @labpics/motion
```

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
const indicator = row?.querySelector('span')
if (!row || !indicator) throw new Error('Добавьте переключатель .period с индикатором')
for (const button of row.querySelectorAll('button')) {
  button.onclick = () => animate(indicator, {
    x: button.offsetLeft,
    width: button.offsetWidth,
  })
}
row.querySelector('button')?.click()
```

Если во время движения изменится только ширина кнопки, передайте новую
ширину. Подсветка продолжит ехать к прежней точке.

## Покажите список

Добавьте класс `card` карточкам и вызовите `reveal`, когда они окажутся на странице.

```js
import { reveal } from '@labpics/motion'

reveal('.card', { stagger: 35 })
```

Карточки появляются с интервалом 35 мс. Пружина поднимает каждую на 12 пикселей
до её места в сетке. Позиция и прозрачность в конце движения берутся из CSS.
Этот пример добавляет к сборке **меньше 1 КБ gzip**.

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
