/**
 * qwik/index.ts — Qwik-биндинг (subpath ./qwik, S19).
 *
 * Резумабельность диктует форму: живой MotionValue НЕ сериализуем — хранится
 * как noSerialize (после резюма undefined) и пересоздаётся на клиенте в
 * useVisibleTask$. Управление — ЧЕРЕЗ СИГНАЛ target, а не через функцию:
 * сигналы сериализуемы и переживают резюм; потребитель пишет
 * `spring.target.value = 100`, драйвер-таска трекает сигнал и гонит физику.
 *
 * Две таски по ответственности: init-таска (без track) создаёт MotionValue
 * один раз и регистрирует destroy на unmount — в драйвер-таске cleanup нельзя,
 * он выполняется перед КАЖДЫМ re-run по track и убил бы физику на первой же
 * смене цели. Драйвер-таска только трекает target и передаёт его ядру.
 *
 * Reduced-motion — смена ХАРАКТЕРА: MotionValue.snapTo синхронно эмитит
 * в сигнал, гасит прежний полёт и централизует finite-валидацию.
 *
 * Шов requestFrame — client-only тестовая инъекция: функция не сериализуема,
 * через resume-границу не переносится (в SSR-приложении оставляйте дефолт).
 *
 * Mid-flight резюм: сериализуются только сигналы value/target — скорость
 * пружины несериализуема принципиально, после резюма анимация дожимает к
 * цели с нулевой начальной скоростью (перезапуск дуги, не бесшовный подхват).
 * Это ограничение резумабельности, не дефект.
 */

import {
  noSerialize,
  useSignal,
  useVisibleTask$,
  type NoSerialize,
  type Signal,
} from '@builder.io/qwik';
import type { MotionValue, MotionValueOptions } from '../motion-value.js';
import { createBoundValue } from '../internal/binding-value.js';

type SpringOptions = MotionValueOptions['spring'] & Pick<MotionValueOptions, 'clamp'>;
const DEFAULT_SPRING: SpringOptions = { mass: 1, stiffness: 200, damping: 20 };

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Ручки пружины: читаемое значение + сигнал-цель (пиши в target.value). */
export interface QwikSpring {
  /** Текущее анимированное значение (для стилей/рендера). */
  readonly value: Signal<number>;
  /** Цель: присваивание запускает анимацию. Сериализуем, переживает резюм. */
  readonly target: Signal<number>;
}

/**
 * Числовое значение, анимируемое пружиной к `target.value`. response в мс, для opacity укажите clamp: true.
 *
 * @example
 * ```tsx
 * const x = useSpring(0, { response: 360, bounce: 0.3 });
 * <div style={{ transform: `translateX(${x.value.value}px)` }}
 *      onClick$={() => { x.target.value = 100; }} />
 * ```
 */
export function useSpring(
  initial: number,
  spring: SpringOptions = DEFAULT_SPRING,
  reducedMotionMode: 'instant' | 'fade' = 'instant',
  requestFrame?: MotionValueOptions['requestFrame'],
): QwikSpring {
  const value = useSignal(initial);
  const target = useSignal(initial);
  const mvRef = useSignal<NoSerialize<MotionValue>>();

  // Init: один раз на клиенте (после резюма mvRef пуст — пересоздание).
  // Cleanup ЗДЕСЬ: таска без track не перезапускается — destroy только unmount.
  useVisibleTask$(({ cleanup }) => {
    // Гард от двойного прогона init-таски. При канонической семантике Qwik
    // (cleanup перед каждым re-run) он поведенчески эквивалентен безусловной
    // ветке (эквивалентный мутант) — оставлен как защита от неопределённого
    // re-visible поведения стратегий intersection-observer.
    if (mvRef.value === undefined) {
      const mv = createBoundValue({
        initial: value.value,
        spring,
        clamp: spring.clamp,
        requestFrame,
      });
      mv.onChange((v) => {
        value.value = v;
      });
      mvRef.value = noSerialize(mv);
    }
    cleanup(() => {
      mvRef.value?.destroy();
      mvRef.value = undefined; // гейт для reduced-записей после unmount
    });
  });

  // Драйвер: трекает цель, передаёт ядру (или снапает при reduced).
  useVisibleTask$(({ track }) => {
    const t = track(() => target.value);
    const mv = mvRef.value;
    if (mv === undefined) return; // до init/после unmount — запись не проходит
    if (prefersReducedMotion()) {
      // Подписка транслирует снап в сигнал; ядро одновременно гасит
      // полёт, инвалидирует stale-кадр и защищает CSS-safe контракт.
      mv.snapTo(t);
      void reducedMotionMode;
    } else {
      mv.setTarget(t);
    }
  });

  return { value, target };
}
