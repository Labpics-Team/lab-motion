# Lab Motion

Библиотека анимаций для JavaScript и TypeScript без зависимостей. Компилирует пружины в нативные анимации браузера и на лету перестраивает траекторию, сохраняя инерцию.

[**962 байта gzip**](https://github.com/Labpics-Team/lab-motion/tree/v0.6.0/src/native "@labpics/motion/native 0.6.0") для нативных переходов. **0 вызовов JavaScript на кадр.**

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.png">
  <img src="https://raw.githubusercontent.com/Labpics-Team/lab-motion/df5e8e17ca7229e63f0e63d05066c25d9cabdf26/docs/images/period-switch.gif" alt="Подсветка переключателя периода разворачивается на пути к кнопке «Год» и останавливается под кнопкой «Неделя».">
</picture>

```sh
pnpm add @labpics/motion
```

```js
import { animate } from '@labpics/motion'

animate('.card', { x: 240 })
```

[Начало работы](docs/getting-started.md) · [Рецепты](docs/recipes.md) · [API](docs/api.md) · [Переход с другой библиотеки](docs/migration.md)

[Участие в проекте](https://github.com/Labpics-Team/lab-motion/blob/main/CONTRIBUTING.md) ·
[Безопасность](https://github.com/Labpics-Team/lab-motion/blob/main/SECURITY.md) · [MIT](LICENSE)
