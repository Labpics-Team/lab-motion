/**
 * preact/index.ts — Preact-биндинг (subpath ./preact, S19).
 *
 * Зеркало react-биндинга поверх `preact/hooks` (сигнатуры хуков идентичны;
 * preact — optional peerDependency, ядро о фреймворке не знает). Отдельный
 * субпуть, а не алиас: у Preact свой рантайм, preact/compat не требуется.
 *
 * Reduced-motion — смена ХАРАКТЕРА (инвариант пакета): при
 * prefers-reduced-motion useSpring снапает значение к цели немедленно;
 * 'fade' с точки зрения значения идентичен — мягкость добавляет потребитель
 * CSS-переходом.
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { MotionValue, MotionValueOptions } from '../motion-value.js';
import { createBoundValue } from '../internal/binding-value.js';

type SpringOptions = MotionValueOptions['spring'] & Pick<MotionValueOptions, 'clamp'>;
const DEFAULT_SPRING: SpringOptions = { mass: 1, stiffness: 200, damping: 20 };

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * MotionValue стабилен при тех же параметрах пружины и часах.
 * Новая пружина наследует положение и скорость. Цель задаёт mv.setTarget(value).
 */
export function useMotionValue(
  initial: number,
  spring: SpringOptions = DEFAULT_SPRING,
  requestFrame?: MotionValueOptions['requestFrame'],
): MotionValue {
  const current = useRef<MotionValue | null>(null);
  // initial задаёт лишь первую позу. Новый объект с теми же числами не прерывает полёт.
  const mv = useMemo(() => createBoundValue({
    initial: current.current?.value ?? initial,
    initialVelocity: current.current?.velocity,
    spring,
    clamp: spring.clamp,
    requestFrame,
  }), [spring.response, spring.bounce, spring.clamp, spring.mass, spring.stiffness, spring.damping, requestFrame]);

  useEffect(() => {
    current.current = mv;
    return () => mv.destroy();
  }, [mv]);

  return mv;
}

/**
 * Числовое значение, анимируемое пружиной к `target`; ре-таргет mid-flight
 * подхватывает скорость. response в мс, для opacity укажите clamp: true.
 *
 * @example
 * ```tsx
 * const x = useSpring(open ? 100 : 0, { response: 360, bounce: 0.3 });
 * <div style={{ transform: `translateX(${x}px)` }} />
 * ```
 */
export function useSpring(
  target: number,
  spring: SpringOptions = DEFAULT_SPRING,
  reducedMotionMode: 'instant' | 'fade' = 'instant',
  requestFrame?: MotionValueOptions['requestFrame'],
): number {
  const [value, setValue] = useState<number>(target);
  const mv = useMotionValue(target, spring, requestFrame);

  useEffect(() => {
    return mv.onChange((v) => {
      setValue(v);
    });
  }, [mv]);

  useEffect(() => {
    if (prefersReducedMotion()) {
      // snapTo одновременно валидирует target, гасит полёт и эмитит
      // в уже подписанный Preact state без дублирования политики ядра.
      mv.snapTo(target);
      void reducedMotionMode;
    } else {
      mv.setTarget(target);
    }
  }, [mv, target, reducedMotionMode]);

  return value;
}
