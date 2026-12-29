/**
 * @labpics/motion/vue — Vue 3 bindings for the headless motion engine.
 *
 * Subpath export: import { useSpring, useMotionValue, vMotion } from '@labpics/motion/vue'
 *
 * Zero runtime dependencies — vue is a peerDependency only.
 * CSS-safe: only finite values emitted.
 * Compatible with Vue 3 Composition API.
 *
 * Reduced-motion policy (northInvariant #5):
 *   When window.matchMedia('(prefers-reduced-motion: reduce)').matches:
 *   - 'instant' (default): value jumps to target immediately without spring animation.
 *   - 'fade': value jumps to target immediately; caller is expected to apply a
 *     short CSS `transition: opacity 0.2s` on the element for a soft CHARACTER.
 *   Both modes change CHARACTER, not hard-off: the element always reaches the
 *   target; only the interpolation style changes.
 *
 * v-motion directive:
 *   Declarative spring animation on a DOM element.
 *   Usage:
 *     <div v-motion="{ target: 100, property: 'opacity' }" />
 *     <div v-motion="{ target: x, property: 'transform', template: 'translateX({v}px)' }" />
 *   The directive delegates DOM writes to the onStep callback (MotionValue/onStep
 *   boundary) — the motion core remains zero-DOM.
 *   SSR-safe: no window/document access on import.
 */

import { ref, watch, onUnmounted, getCurrentInstance, type Ref, type ObjectDirective } from 'vue';
import * as Vue from 'vue';
import type { MotionValue, MotionValueOptions, RequestFrameFn } from '../motion-value.js';
import { createBoundValue } from '../internal/binding-value.js';
import { renderTemplateValue } from '../internal/template.js';

type SpringOptions = MotionValueOptions['spring'] & Pick<MotionValueOptions, 'clamp'>;
const DEFAULT_SPRING: SpringOptions = { mass: 1, stiffness: 200, damping: 20 };

// ─── Reduced-motion detection ─────────────────────────────────────────────

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ─── useMotionValue ───────────────────────────────────────────────────────

/**
 * Создаёт MotionValue с уборкой при остановке текущего Vue scope.
 * Вне scope владелец вызывает destroy() явно.
 *
 * @param initial - Initial numeric value. Must be finite.
 * @param spring - Response in ms and bounce, or physical parameters. Use clamp: true for opacity.
 * @param requestFrame - Injectable rAF seam for deterministic testing.
 *
 * @example
 * ```ts
 * const mv = useMotionValue(0, { mass: 1, stiffness: 200, damping: 20 });
 * mv.setTarget(100);
 * ```
 */
export function useMotionValue(
  initial: number,
  spring: SpringOptions = DEFAULT_SPRING,
  requestFrame?: MotionValueOptions['requestFrame'],
): MotionValue {
  const mv = createBoundValue({ initial, spring, clamp: spring.clamp, requestFrame });
  onDispose(() => mv.destroy());
  return mv;
}

function onDispose(cleanup: () => void): void {
  // Vue 3.0/3.1 have no effect scopes. Outside a scope the caller owns cleanup.
  if (Vue.getCurrentScope?.()) Vue.onScopeDispose(cleanup);
  else if (getCurrentInstance()) onUnmounted(cleanup);
}

function springInputs(spring: SpringOptions) {
  return [spring.response, spring.bounce, spring.clamp, spring.mass, spring.stiffness, spring.damping];
}

function drive(mv: MotionValue, target: number): void {
  if (prefersReducedMotion()) mv.snapTo(target);
  else mv.setTarget(target);
}

// Both reactive sources and directives may pass the same object with changed fields,
// or a fresh literal on every render. Only a change to the settings replaces the spring.
function bindSpring(initial: number, spring: SpringOptions, clock: RequestFrameFn | undefined, write: (v: number) => void) {
  let inputs = springInputs(spring);
  let mv = createBoundValue({ initial, spring, clamp: spring.clamp, requestFrame: clock });
  mv.onChange(write);
  return {
    get value() { return mv.value; },
    destroy() { mv.destroy(); },
    update(target: number, next: SpringOptions, requestFrame = clock, settings = springInputs(next)) {
      if (requestFrame === clock && inputs.every((v, i) => v === settings[i])) {
        drive(mv, target);
        return;
      }
      const replacement = createBoundValue({
        initial: mv.value, initialVelocity: mv.velocity, spring: next, clamp: next.clamp, requestFrame,
      });
      // Validate the new target before publishing or interrupting the previous run.
      try {
        drive(replacement, target);
        replacement.onChange(write);
      } catch (error) {
        replacement.destroy();
        throw error;
      }
      mv.destroy();
      mv = replacement;
      inputs = settings;
      clock = requestFrame;
    },
  };
}

// ─── useSpring ────────────────────────────────────────────────────────────

/**
 * Animates a numeric value toward a reactive `target` using spring physics.
 *
 * Watches the `target` ref/getter and smoothly re-animates on change (velocity
 * is preserved across re-targeting — no jank).
 *
 * Reduced-motion behaviour:
 *   If `prefers-reduced-motion: reduce` is active, the CHARACTER changes:
 *   - reducedMotionMode = 'instant' (default): value snaps to target immediately.
 *   - reducedMotionMode = 'fade': value jumps to target; caller applies CSS transition.
 *   In both cases the element still reaches the target — only the style changes.
 *
 * @param target - A Vue ref or getter returning the target numeric value.
 * @param spring - Response in ms and bounce, or physical parameters. Reactive changes preserve velocity.
 * @param reducedMotionMode - 'instant' | 'fade'. Default: 'instant'.
 * @param requestFrame - Injectable rAF seam for deterministic testing.
 * @returns A readonly Vue ref with the current animated value.
 *
 * @example
 * ```vue
 * <script setup>
 * import { ref } from 'vue';
 * import { useSpring } from '@labpics/motion/vue';
 *
 * const open = ref(false);
 * const x = useSpring(() => open.value ? 100 : 0, { response: 360, bounce: 0.3 });
 * </script>
 *
 * <template>
 *   <div :style="{ transform: `translateX(${x}px)` }" />
 *   <button @click="open = !open">Toggle</button>
 * </template>
 */
export function useSpring(
  target: Ref<number> | (() => number),
  spring: SpringOptions = DEFAULT_SPRING,
  reducedMotionMode: 'instant' | 'fade' = 'instant',
  requestFrame?: MotionValueOptions['requestFrame'],
): Readonly<Ref<number>> {
  const getTarget = typeof target === 'function' ? target : () => target.value;
  const value = ref(getTarget());
  const binding = bindSpring(value.value, spring, requestFrame, v => { value.value = v; });
  onDispose(binding.destroy);
  watch(
    () => ({ target: getTarget(), settings: springInputs(spring) }),
    next => binding.update(next.target, spring, requestFrame, next.settings),
  );
  void reducedMotionMode; // Both modes snap the number. The caller supplies the CSS fade.
  return value;
}

// ─── v-motion directive ───────────────────────────────────────────────────

/**
 * Options accepted by the v-motion directive's binding value.
 *
 * @example
 * ```vue
 * <!-- Animate opacity 0→1 with spring -->
 * <div v-motion="{ target: 1, property: 'opacity', from: 0 }" />
 *
 * <!-- Animate translateX with a template string -->
 * <div v-motion="{ target: 200, property: 'transform', template: 'translateX({v}px)' }" />
 *
 * <!-- Custom spring params -->
 * <div v-motion="{ target: 1, property: 'opacity', spring: { mass: 1, stiffness: 300, damping: 28 } }" />
 * ```
 */
export interface MotionDirectiveValue {
  /** Target numeric value to animate toward. Required. */
  target: number;
  /**
   * CSS property name to write (e.g. 'opacity', 'transform').
   * Default: 'opacity'.
   */
  property?: string;
  /**
   * Template string for the CSS value. Use `{v}` as placeholder for the
   * animated number. Default: '{v}' (writes the raw number as a string).
   * Example: 'translateX({v}px)', 'scale({v})', 'rgba(0,0,0,{v})'.
   */
  template?: string;
  /** Initial value for the animation. Defaults to the target. */
  from?: number;
  /** Response in ms and bounce, or physical parameters. Use clamp: true for opacity. */
  spring?: SpringOptions;
  /**
   * Reduced-motion character mode.
   * 'instant': snap immediately (default).
   * 'fade':    snap immediately; add `transition: opacity 0.2s` in CSS for soft CHARACTER.
   */
  reducedMotionMode?: 'instant' | 'fade';
  /**
   * Injectable requestAnimationFrame seam (for deterministic testing).
   * If omitted, uses global requestAnimationFrame.
   */
  requestFrame?: RequestFrameFn;
}

/** Internal per-element state stored in the WeakMap. */
interface DirectiveState {
  binding: ReturnType<typeof bindSpring>;
  presentation: { property: string; template: string };
}

/**
 * Per-element state registry (WeakMap — GC-friendly, no DOM attribute pollution,
 * SSR-safe: created on first mount only inside mounted hook).
 */
const _directiveState = new WeakMap<Element, DirectiveState>();

/**
 * Apply the animated value to the element's style.
 * Delegation boundary: this is the ONLY place that writes to the DOM.
 * The motion core (MotionValue / spring solver) remains zero-DOM.
 * SSR/Node-safe: checks for HTMLElement existence before accessing `.style`.
 */
function _applyValue(
  el: Element,
  value: number,
  property: string,
  template: string,
  previousProperty?: string,
): void {
  // Guard: el must have a `.style` property (HTMLElement in browser, or stub in tests).
  // Avoids `instanceof HTMLElement` which throws ReferenceError in Node/SSR environments.
  const style = (el as unknown as { style?: Record<string, string> }).style;
  if (!style || typeof style !== 'object') return;
  // Write via CSSStyleDeclaration key-access (handles camelCase and shorthand props).
  style[property] = renderTemplateValue(template, value);
  // Presentation ownership moves only after the new value was accepted and
  // written; rejected targets therefore leave the previous channel untouched.
  if (previousProperty !== undefined && previousProperty !== property) {
    style[previousProperty] = '';
  }
}

/**
 * Vue 3 custom directive: `v-motion`
 *
 * Declaratively animates a CSS property on a DOM element using spring physics.
 * Кадры пишутся через `onChange`; смена property/template переформатирует
 * текущее значение через тот же `_applyValue`; motion-core остаётся zero-DOM.
 * SSR-safe: mounted/updated/unmounted hooks only run client-side (Vue skips them on SSR).
 * reduced-motion: switches CHARACTER to instant snap, never hard-off.
 *
 * Registration (global):
 * ```ts
 * import { vMotion } from '@labpics/motion/vue';
 * app.directive('motion', vMotion);
 * ```
 *
 * Registration (local):
 * ```vue
 * <script setup>
 * import { vMotion } from '@labpics/motion/vue';
 * const vMotionDir = vMotion; // Vue picks up directives named v* in setup
 * </script>
 * ```
 */
export const vMotion: ObjectDirective<Element, MotionDirectiveValue> = {
  mounted(el: Element, { value: opts }) {
    const presentation = { property: opts.property ?? 'opacity', template: opts.template ?? '{v}' };
    const initial = opts.from !== undefined && Number.isFinite(opts.from) ? opts.from : opts.target;
    const spring = opts.spring ?? DEFAULT_SPRING;
    const binding = bindSpring(initial, spring, opts.requestFrame, v => {
      _applyValue(el, v, presentation.property, presentation.template);
    });
    _directiveState.set(el, { binding, presentation });
    try {
      binding.update(opts.target, spring);
    } catch (error) {
      // Vue need not run unmounted after a failed mount.
      binding.destroy();
      _directiveState.delete(el);
      throw error;
    }
  },

  updated(el: Element, { value: opts }) {
    const state = _directiveState.get(el);
    if (!state) return;
    const { binding, presentation } = state;
    const { property: previousProperty, template: previousTemplate } = presentation;
    const { property = 'opacity', template = '{v}' } = opts;
    presentation.property = property;
    presentation.template = template;
    try {
      binding.update(opts.target, opts.spring ?? DEFAULT_SPRING, opts.requestFrame);
    } catch (error) {
      // Queued frames still belong to the previous presentation on rejected updates.
      presentation.property = previousProperty;
      presentation.template = previousTemplate;
      throw error;
    }
    if (property !== previousProperty || template !== previousTemplate) {
      _applyValue(el, binding.value, property, template, previousProperty);
    }
  },

  unmounted(el: Element) {
    _directiveState.get(el)?.binding.destroy();
    _directiveState.delete(el);
  },
};
