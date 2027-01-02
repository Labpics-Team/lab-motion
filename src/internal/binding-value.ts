/**
 * internal/binding-value.ts — MotionValue, пред-подключённый к ОБЩЕМУ кадру.
 *
 * Единый источник для всех биндингов (react/svelte/vue/…): без инжектированного
 * requestFrame значение садится на разделяемый цикл `asRequestFrame()` — один
 * rAF на ВСЕ живые значения приложения (закрывает D11 по умолчанию, как shared
 * ticker у Framer Motion / GSAP / anime.js). Инжектированный клок (тесты,
 * кастомный планировщик) выигрывает — детерминизм биндинг-тестов не затронут.
 *
 * ⚠️ ТОЛЬКО для биндингов. Ядро (index.ts и его граф) НЕ импортирует этот файл:
 * иначе ./frame втянулся бы в core-бандл и нарушил инвариант «ядро не знает про
 * ./frame» (инверсия зависимости PR #40). Связь frame появляется лишь в том
 * субпуте-биндинге, который реально импортирует хелпер.
 */

import { asRequestFrame } from '../frame/index.js';
import { MotionValue, type MotionValueOptions } from '../motion-value.js';

/** response в мс и bounce либо физические параметры. Для opacity укажите clamp: true. */
export type SpringOptions = MotionValueOptions['spring'] & Pick<MotionValueOptions, 'clamp'>;
export const DEFAULT_SPRING: SpringOptions = { mass: 1, stiffness: 200, damping: 20 };

/** Рендер с новой ссылкой и теми же числами не прерывает движение. */
export function springInputs(spring: SpringOptions): readonly (number | boolean | undefined)[] {
  return [spring.response, spring.bounce, spring.clamp, spring.mass, spring.stiffness, spring.damping];
}

/** Если собственные часы не заданы, все значения делят кадр приложения. */
export function createBoundValue(opts: MotionValueOptions & { spring: SpringOptions }): MotionValue {
  return new MotionValue({
    ...opts,
    clamp: opts.clamp ?? opts.spring.clamp,
    requestFrame: opts.requestFrame ?? asRequestFrame(),
  });
}

/** A frame may have arrived after render. Transfer the last pose before subscribing. */
export function commitBoundValue(slot: { current: MotionValue | null }, next: MotionValue): () => void {
  const prior = slot.current;
  if (prior && !next._epoch) {
    next._value = next._target = prior.value;
    next._velocity = prior.velocity;
  }
  slot.current = next;
  return () => next.destroy();
}
