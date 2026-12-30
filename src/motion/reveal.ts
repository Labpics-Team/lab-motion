import type { MotionTarget, MotionResult, Disposable } from './types.js';
import { FINISHED, STOPPED } from './model.js';
import { curve, SETTLE_MS } from './settle.js';

export interface RevealOptions {
  /** Начальное смещение в пикселях. */
  readonly y?: number;
  /** Интервал между появлениями в миллисекундах. */
  readonly stagger?: number;
}
export interface Reveal extends Disposable {
  readonly finished: Promise<MotionResult>;
}

const active = /* @__PURE__ */ new WeakMap<Element, () => void>();

let easing: string | undefined;
/** Показывает элементы в порядке списка. Финальную позу задаёт CSS. */
export function reveal(target: MotionTarget, { y = 12, stagger = 0 }: RevealOptions = {}): Reveal {
  const list = new Set(typeof target === 'string' ? document.querySelectorAll(target)
    : 'animate' in target ? [target] : Array.from(target));
  if (![y, stagger, stagger * (list.size - 1)].every(Number.isFinite) || stagger < 0) throw new TypeError('reveal');
  for (const el of list) if (el?.nodeType !== 1 || !el.animate) throw new TypeError('reveal');
  function dispose(): void { for (const el of list) active.get(el)?.(); }
  dispose();
  const finished = new Promise<MotionResult>(resolve => {
    if (!list.size || matchMedia('(prefers-reduced-motion)').matches) {
      list.clear();
      return resolve(FINISHED);
    }
    // Смешивание translate с CSS удерживает эффект на главном потоке.
    // Сначала читаем весь список. Складывать нужно только с заданным смещением.
    const shifted = Array.from(list, el => getComputedStyle(el).translate !== 'none');
    const translate = `0 ${y}px`;
    const template = new KeyframeEffect(null, [{ opacity: 0, translate }, {}],
      { duration: SETTLE_MS, easing: easing ??= curve(0, 1), fill: 'backwards' });
    let index = 0, status = FINISHED;
    function done(element: Element): void {
      if (!list.delete(element)) return;
      active.delete(element);
      if (!list.size) resolve(status);
    }
    for (const element of list) {
      const effect = new KeyframeEffect(template);
      if (shifted[index]) effect.setKeyframes([
        { offset: 0, opacity: 0 }, { offset: 0, translate, composite: 'add' }, {},
      ]);
      if (stagger) effect.updateTiming({ delay: index * stagger });
      index++;
      effect.target = element;
      const animation = new Animation(effect, element.ownerDocument.timeline);
      const cancel = (): void => {
        status = STOPPED;
        animation.cancel();
        done(element);
      };
      active.set(element, cancel);
      animation.play();
      animation.finished.then(() => done(element), cancel);
    }
  });
  return { finished, dispose };
}
