---
layout: doc
sidebar: false
aside: false
prev: false
next: false
pageClass: motion-home
title: Lab Motion
titleTemplate: false
---

<script setup>
import SpringDemo from './.vitepress/theme/spring-demo.vue'
</script>

# Lab Motion

Анимации для JavaScript и TypeScript без зависимостей.

[Начать](getting-started.md) [Справочник API](api.md)

## Настройте пружину

[Как устроен переключатель](getting-started.md#смените-цель-на-ходу) · [Как получить CSS в коде](compositor.md#пружина-для-css-и-web-animations)

<ClientOnly><SpringDemo /></ClientOnly>

## Примеры

- [Перенести анимацию с GSAP](migration.md#с-gsap), сохранив длительность и задержки.

- [Перехватить шторку](compositor.md#шторка-с-прерываемым-закрытием) и убрать её со страницы, только если она закрылась.
- [Получить переход для CSS](compositor.md#пружина-для-css-и-web-animations) с длительностью и кривой пружины.
- [Двигать несколько слоёв](behaviors.md#параллакс-от-одного-значения) одной записью на кадр.
