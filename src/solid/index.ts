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
import type { MotionValue, MotionValueOptions } from '../motion-value.js';
import { createBoundValue } from '../internal/binding-value.js';
import { type SpringParams } from '../spring.js';

const DEFAULT_SPRING: SpringParams = { mass: 1, stiffness: 200, damping: 20 };

/**
 * Живой MotionValue + dispose. Для продвинутого управления (velocity,
 * onChange-подписки); в компоненте уборка автоматическая через onCleanup.
 */
export function createMotionValue(
  initial: number,
  spring: SpringParams = DEFAULT_SPRING,
  requestFrame?: MotionValueOptions['requestFrame'],
): [MotionValue, () => void] {
  const mv = createBoundValue({ initial, spring, requestFrame });
  const dispose = (): void => {
    mv.destroy();
  };
  if (getOwner() !== null) onCleanup(dispose);
  return [mv, dispose];
}

/**
 * Числовой сигнал, анимируемый пружиной к цели.
 *
 * @returns [value, setTarget, destroy] — аксессор значения, установка цели
 *   (mid-flight подхватывает скорость), явная уборка для ownerless-кода.
 *
 * @example
 * ```tsx
 * const [x, setX] = createSpring(0, { mass: 1, stiffness: 300, damping: 30 });
 * <div style={{ transform: `translateX(${x()}px)` }} onClick={() => setX(100)} />
 * ```
 */
export function createSpring(
  initial: number,
  spring: SpringParams = DEFAULT_SPRING,
  reducedMotionMode: 'instant' | 'fade' = 'instant',
  requestFrame?: MotionValueOptions['requestFrame'],
): [() => number, (target: number) => void, () => void] {
  const [value, setValue] = createSignal(initial);
  const [mv, disposeMv] = createMotionValue(initial, spring, requestFrame);

  mv.onChange((v) => {
    setValue(v);
  });

  let destroyed = false;
  let target = initial;
  const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : undefined;
  const settleReduced = (): void => {
    if (!destroyed && media?.matches) mv.snapTo(target);
  };
  media?.addEventListener?.('change', settleReduced);
  // Слушателей чистит mv.destroy() (listeners.clear в ядре) — отдельная
  // отписка была бы эквивалентным мутантом. Флаг не даёт адаптеру
  // опрашивать среду и диспетчить в уже разрушенное ядро. Двойной destroy безопасен.
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    media?.removeEventListener?.('change', settleReduced);
    disposeMv();
  };
  if (getOwner() !== null) onCleanup(destroy);

  const setTarget = (next: number): void => {
    if (destroyed) return;
    // Некорректная попытка не должна перезаписывать последнюю принятую цель.
    // Ядро сообщит об ошибке в обеих ветках.
    if (Number.isFinite(next)) target = next;
    if (media?.matches) {
      // Сигнал уже подписан на MotionValue: доменный снап закрывает
      // валидацию, сброс скорости и инвалидацию stale-кадра.
      mv.snapTo(next);
      void reducedMotionMode;
    } else {
      mv.setTarget(next);
    }
  };

  return [value, setTarget, destroy];
}
