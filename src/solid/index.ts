/**
 * solid/index.ts — Solid-биндинг (subpath ./solid, S19).
 *
 * Тонкий адаптер headless-ядра к сигналам Solid: ядро ничего не знает о
 * фреймворке, solid-js — optional peerDependency. Идиома Solid — create*-
 * примитивы, значение читается вызовом аксессора: `x()`.
 *
 * Уборка двухканальная: onCleanup регистрируется ТОЛЬКО при живом owner'е
 * (getOwner() — вне реактивного корня onCleanup никогда не выполнится и
 * сыплет dev-предупреждение), плюс всегда возвращается явный destroy для
 * ownerless-использования.
 *
 * Reduced-motion — смена ХАРАКТЕРА (инвариант пакета): при
 * prefers-reduced-motion текущее движение завершается на последней цели,
 * а setTarget снапает значение синхронно, без пружины;
 * 'fade' с точки зрения сигнала идентичен — мягкость добавляет потребитель
 * CSS-переходом на своём элементе.
 */

import { createSignal, getOwner, onCleanup } from 'solid-js';
import { finite } from '../internal/spring-loop.js';
import type { MotionValue, MotionValueOptions } from '../motion-value.js';
import { createBoundValue, DEFAULT_SPRING, type SpringOptions } from '../internal/binding-value.js';

/**
 * Живой MotionValue с velocity, finished и подписками. Отскок по умолчанию виден.
 * В компоненте уборка автоматическая через onCleanup, вне компонента вызовите dispose().
 */
export function createMotionValue(
  initial: number,
  spring: SpringOptions = DEFAULT_SPRING,
  requestFrame?: MotionValueOptions['requestFrame'],
): [MotionValue, () => void] {
  const mv = createBoundValue({ initial, spring, clamp: spring.clamp ?? false, requestFrame });
  const dispose = (): void => {
    mv.destroy();
  };
  if (getOwner() !== null) onCleanup(dispose);
  return [mv, dispose];
}

/**
 * Пружина для числового сигнала. Для opacity укажите clamp: true.
 *
 * @returns [value, setTarget, destroy] — аксессор значения, установка цели
 *   (второй аргумент — время события в мс), явная уборка вне компонента.
 *
 * @example
 * ```tsx
 * const [x, setX] = createSpring(0, { response: 360, bounce: 0.3 });
 * <div style={{ transform: `translateX(${x()}px)` }} onClick={() => setX(100)} />
 * ```
 */
export function createSpring(
  initial: number,
  spring: SpringOptions = DEFAULT_SPRING,
  reducedMotionMode: 'instant' | 'fade' = 'instant',
  requestFrame?: MotionValueOptions['requestFrame'],
): [() => number, (target: number, time?: number) => void, () => void] {
  const [value, setValue] = createSignal(initial);
  const mv = createBoundValue({ initial, spring, clamp: spring.clamp ?? false, requestFrame });
  mv.onChange(setValue);

  let destroyed = false;
  let target = initial;
  const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : undefined;
  const settleReduced = (): void => {
    if (!destroyed && media?.matches) mv.snapTo(target);
  };
  media?.addEventListener?.('change', settleReduced);
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    media?.removeEventListener?.('change', settleReduced);
    mv.destroy();
  };
  if (getOwner() !== null) onCleanup(destroy);

  const setTarget = (next: number, time?: number): void => {
    if (destroyed) return;
    // Сохраняем только корректную цель, в том числе при мгновенном переходе.
    if (time !== undefined) finite(time);
    target = finite(next);
    if (media?.matches) {
      // Сигнал уже подписан на MotionValue: доменный снап закрывает
      // валидацию, сброс скорости и инвалидацию stale-кадра.
      mv.snapTo(next);
      void reducedMotionMode;
    } else {
      mv.setTarget(next, time);
    }
  };

  return [value, setTarget, destroy];
}
