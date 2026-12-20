/**
 * Минимальный DOM-фасад для доверенной платформы: to-only значения компилируются
 * в native WAAPI, а пружина — в CSS linear(). Hostile/polyfill-защита, C1-подхват
 * и произвольные keyframes принадлежат основному animate.
 */

import { nativeFinished } from '../internal/native-finished.js';
import { springLinear, type NativeSpring } from './spring-linear.js';

export type { NativeSpring } from './spring-linear.js';

interface NativeCommonOptions {
  readonly delay?: number | undefined;
  readonly stagger?: number | undefined;
  /** Явное значение; иначе prefers-reduced-motion читается в момент вызова. */
  readonly reducedMotion?: boolean | undefined;
}

export type NativeOptions = NativeCommonOptions & ({
  /** Пружина из покоя; по умолчанию mass/stiffness/damping = 1/170/26. */
  readonly spring?: NativeSpring | undefined;
  readonly duration?: never;
  readonly ease?: never;
} | {
  readonly spring?: never;
  /** Tween-длительность в миллисекундах. */
  readonly duration: number;
  /** Нативная CSS easing-строка tween. */
  readonly ease?: string | undefined;
});

export type NativeProps = Record<string, string | number | undefined> & {
  /** Вся CSS translate longhand: независимыми x/y владеет основной animate. */
  readonly translate?: string | undefined;
  readonly scale?: number | undefined;
  readonly rotate?: number | undefined;
};

export type NativeTarget = Element | string | Iterable<Element> | ArrayLike<Element>;

export type NativeControls = Animation[] & { finished: Promise<Animation[]> };

/**
 * Анимирует одну или несколько DOM-целей на native WAAPI.
 *
 * Требует нативные WAAPI с копированием KeyframeEffect и CSS linear().
 */
export function animate(
  target: NativeTarget,
  props: NativeProps,
  options: NativeOptions = {},
): NativeControls {
  const source = typeof target === 'string'
    ? document.querySelectorAll(target)
    : 'animate' in target ? [target] : target;
  const { scale, rotate, ...frame } = props;
  if (scale != null) frame.scale = scale;
  if (rotate != null) frame.rotate = `${rotate}deg`;

  let { duration, ease: easing = 'ease' } = options;
  if (duration == null) [duration, easing] = springLinear(options.spring);
  const reduced = options.reducedMotion
    ?? globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let template: KeyframeEffect;
  const animations = Array.from(source, (element, index) => {
    const timing: KeyframeAnimationOptions = {
      duration: reduced ? 0 : duration,
      easing: reduced ? 'linear' : easing,
      delay: reduced ? 0 : (options.delay ?? 0) + (options.stagger ?? 0) * index,
      fill: 'both',
    };
    // У чужого документа своя шкала времени. Для одиночной цели копия не нужна.
    if (element === target || !element.ownerDocument || element.ownerDocument !== document) {
      return element.animate(frame, timing);
    }
    // Браузер разбирает linear() один раз. Шаблон недоступен даже генератору
    // целей, который меняет уже запущенные эффекты между yield.
    template ??= new KeyframeEffect(null, frame, timing);
    const effect = new KeyframeEffect(template);
    effect.target = element;
    if (options.stagger) effect.updateTiming({ delay: timing.delay });
    const animation = new Animation(effect);
    animation.play();
    return animation;
  }) as NativeControls;
  animations.finished = Promise.all(animations.map(nativeFinished));
  return animations;
}
