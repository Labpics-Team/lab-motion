# Lab Motion

Анимации для веб-интерфейсов на JavaScript и TypeScript. Lab Motion поддерживает
пружины, жесты и переходы между состояниями. Для работы не нужны другие библиотеки.

[![npm](https://img.shields.io/npm/v/%40labpics%2Fmotion)](https://www.npmjs.com/package/@labpics/motion)
[![CI](https://github.com/Labpics-Team/lab-motion/actions/workflows/ci.yml/badge.svg)](https://github.com/Labpics-Team/lab-motion/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/%40labpics%2Fmotion)](LICENSE)

## Установка

```bash
pnpm add @labpics/motion
```

Для браузера нужны ES2022 и `WeakRef`, для сервера — Node.js 22 или новее.
В пакет входят ESM, CommonJS и типы TypeScript. Если используете привязку
к фреймворку, установите сам фреймворк отдельно.

## Подключение

- [Запустить анимацию и остановить её при удалении компонента](docs/getting-started.md)
- [Связать анимацию с состоянием приложения](docs/bindings.md)
- [Анимировать появление и удаление элементов](docs/presence.md)
- [Найти параметры и методы управления](docs/api.md)
- [Перейти с прежней версии](docs/migration.md)

## Разработка

[Как выполняется анимация](docs/architecture.md) ·
[Как измерить размер и производительность](docs/benchmark.md)

[Участие в проекте](https://github.com/Labpics-Team/lab-motion/blob/main/CONTRIBUTING.md) ·
[Найти и запустить тест](https://github.com/Labpics-Team/lab-motion/blob/main/CONTRIBUTING.md#найти-и-запустить-проверку).
[Сообщить об уязвимости](https://github.com/Labpics-Team/lab-motion/blob/main/SECURITY.md).

MIT. Labpics.
