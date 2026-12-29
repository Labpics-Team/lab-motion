/**
 * @labpics/motion/react — React bindings for the headless motion engine.
 *
 * Subpath export: import { useMotionValue, useSpring } from '@labpics/motion/react'
 *
 * Zero runtime dependencies — react is a peerDependency only.
 * CSS-safe: only finite values emitted.
 * Deterministic via injectable requestFrame seam (same contract as MotionValue).
 *
 * Reduced-motion policy (northInvariant #5):
 *   When window.matchMedia('(prefers-reduced-motion: reduce)').matches:
 *   - 'instant' mode (default): value snaps immediately to target without animation.
 *   - 'fade' mode: caller is expected to apply a short CSS transition on their element;
 *     the hook emits the final value immediately so the element can transition via CSS.
 *   Both modes switch CHARACTER, not hard-off — the element still reaches the target
 *   value visually; only the motion style changes (spring vs instant).
 */

import {
  useState,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
  useSyncExternalStore,
} from 'react';
import type { MotionValue, MotionValueOptions, RequestFrameFn } from '../motion-value.js';
import { createBoundValue } from '../internal/binding-value.js';
import { renderTemplateValue } from '../internal/template.js';
import { createMotionConfig } from '../a11y/index.js';

type SpringOptions = MotionValueOptions['spring'] & Pick<MotionValueOptions, 'clamp'>;
const DEFAULT_SPRING: SpringOptions = { mass: 1, stiffness: 200, damping: 20 };

/**
 * useLayoutEffect on the client, useEffect on the server. Effect-binding must
 * write the controlled style SYNCHRONOUSLY before paint (no entrance flash), but
 * useLayoutEffect warns during SSR — so degrade to useEffect where there is no
 * DOM (effects don't run during renderToString anyway).
 */
const useIsoLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

// ─── Reduced-motion detection ─────────────────────────────────────────────

/**
 * Detects the current prefers-reduced-motion preference.
 * Returns false in SSR / non-browser environments (no preference → full motion).
 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ─── useMotionValue ───────────────────────────────────────────────────────

/**
 * Returns the same MotionValue while spring settings and the clock stay the same.
 * A replacement inherits the displayed value and velocity. Set its target with
 * `mv.setTarget(newValue)`.
 *
 * @param initial - Initial numeric value. Must be finite.
 * @param spring - Response in ms and bounce, or physical parameters. Use clamp: true for opacity.
 * @param requestFrame - Injectable rAF seam (default: shared frame loop).
 *
 * @example
 * ```tsx
 * const mv = useMotionValue(0, { response: 360, bounce: 0.3 });
 * useEffect(() => mv.setTarget(100), [mv]);
 * ```
 */
export function useMotionValue(
  initial: number,
  spring: SpringOptions = DEFAULT_SPRING,
  requestFrame?: MotionValueOptions['requestFrame'],
): MotionValue {
  const current = useRef<MotionValue | null>(null);
  // Only the first pose comes from initial. Inline option literals must not restart a flight.
  const mv = useMemo(() => createBoundValue({
    initial: current.current?.value ?? initial,
    initialVelocity: current.current?.velocity,
    spring,
    clamp: spring.clamp,
    requestFrame,
  }), [spring.response, spring.bounce, spring.clamp, spring.mass, spring.stiffness, spring.damping, requestFrame]);

  // Commit ownership before refs attach. StrictMode replays layout/passive effects,
  // but not insertion effects; a discarded render must not destroy the active value.
  useInsertionEffect(() => {
    current.current = mv;
    return () => mv.destroy();
  }, [mv]);

  return mv;
}

// ─── useSpring ────────────────────────────────────────────────────────────

/**
 * Animates a numeric value toward `target` using spring physics.
 *
 * Re-targeting mid-flight preserves velocity (smooth pickup).
 *
 * Reduced-motion behaviour:
 *   If `prefers-reduced-motion: reduce` is active, the CHARACTER of the
 *   animation changes:
 *   - reducedMotionMode = 'instant' (default): value snaps to target immediately
 *     (no spring, no delay — the DOM update is atomic).
 *   - reducedMotionMode = 'fade': value is emitted at target immediately;
 *     the caller should apply a short CSS `transition: opacity 0.2s` on their
 *     element for a soft fade instead of motion.
 *   In both cases the animation does not hard-off — the element still reaches
 *   the target value on every render cycle; only the physical interpolation
 *   style is changed.
 *
 * @param target - The value to animate toward. Changing this triggers re-animation.
 * @param spring - Response in ms and bounce, or physical parameters. Use clamp: true for opacity.
 * @param reducedMotionMode - 'instant' | 'fade'. Default: 'instant'.
 * @param requestFrame - Injectable rAF seam for deterministic testing.
 * @returns The current animated value (starts at `target` on first render).
 *
 * @example
 * ```tsx
 * function Box({ open }: { open: boolean }) {
 *   const x = useSpring(open ? 100 : 0, { response: 360, bounce: 0.3 });
 *   return <div style={{ transform: `translateX(${x}px)` }} />;
 * }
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

  // Subscribe to value changes.
  useEffect(() => {
    return mv.onChange((v) => {
      setValue(v);
    });
  }, [mv]);

  // Drive animation on target change.
  useEffect(() => {
    if (prefersReducedMotion()) {
      // Единый доменный снап гасит полёт и инвалидирует уже
      // поставленный кадр; эмиссия через onChange обновит React state.
      mv.snapTo(target);
      void reducedMotionMode; // mode меняет CSS потребителя, а не числовой путь
    } else {
      mv.setTarget(target);
    }
  }, [mv, target, reducedMotionMode]);

  return value;
}

// ─── useMotionStyle (effect binding, #104) ─────────────────────────────────

/**
 * Options for {@link useMotionStyle}. Mirrors the Vue `v-motion` directive
 * value so both thin adapters expose the same declarative contract.
 */
export interface MotionStyleOptions {
  /** Target numeric value to animate toward. Changing it re-animates. */
  target: number;
  /** CSS property to write (e.g. 'opacity', 'transform'). Default: 'opacity'. */
  property?: string;
  /**
   * Template for the CSS value. `{v}` is the animated number.
   * Default: '{v}' (writes the raw number). Example: 'translateX({v}px)'.
   */
  template?: string;
  /** Initial value. Default: `target` (static until the first retarget). */
  from?: number;
  /** Response in ms and bounce, or physical parameters. Use clamp: true for opacity. */
  spring?: SpringOptions;
  /** Reduced-motion character mode. 'instant' (default) | 'fade'. */
  reducedMotionMode?: 'instant' | 'fade';
  /** Injectable requestAnimationFrame seam (deterministic testing). */
  requestFrame?: RequestFrameFn;
}

/**
 * Write the animated value into an element's style. Delegation boundary — the
 * ONLY place this hook touches the DOM (motion core stays zero-DOM). SSR/Node
 * safe: duck-checks a `.style` object instead of `instanceof HTMLElement`.
 */
function _applyValue(el: unknown, value: number, property: string, template: string): void {
  const style = (el as { style?: Record<string, string> } | null)?.style;
  if (!style || typeof style !== 'object') return;
  style[property] = renderTemplateValue(template, value);
}

/**
 * **Effect binding** (the #104 core): drives a CSS property from a spring
 * WITHOUT re-rendering the component on every frame. Unlike {@link useSpring}
 * (a *render value* — the component re-renders each frame to reflect the
 * number), `useMotionStyle` owns a {@link MotionValue} and writes straight to
 * the element's style inside the subscription callback. The component renders
 * only when `target` (a prop it already owns) changes — never per frame.
 *
 * Returns a stable React ref callback: attach it to the element you want to
 * animate. Cleanup (unsubscribe + destroy) happens on unmount; re-targeting
 * preserves velocity (smooth pickup, C¹). reduced-motion switches CHARACTER to
 * an instant snap (no frames), never hard-off.
 *
 * @example
 * ```tsx
 * function Box({ open }: { open: boolean }) {
 *   const ref = useMotionStyle({
 *     target: open ? 200 : 0,
 *     property: 'transform',
 *     template: 'translateX({v}px)',
 *     from: 0,
 *   });
 *   return <div ref={ref} />; // никакого render на кадр
 * }
 * ```
 */
export function useMotionStyle(options: MotionStyleOptions): (el: HTMLElement | null) => void {
  const { target, reducedMotionMode, property = 'opacity', template = '{v}' } = options;
  const mv = useMotionValue(options.from ?? target, options.spring, options.requestFrame);
  const elRef = useRef<HTMLElement | null>(null);
  const appliedPropertyRef = useRef<string | null>(null);
  const projection = useRef({ mv, property, template });
  useInsertionEffect(() => {
    projection.current = { mv, property, template };
  }, [mv, property, template]);

  // Delegation boundary: write the animated number into the bound element's style
  // using the CURRENT property/template. Re-reads elRef each frame so it survives
  // ref reassignment. NO setState → zero component renders.
  const write = useCallback((v: number): void => {
    const el = elRef.current;
    if (el === null) return;
    const { property, template } = projection.current;
    const previousProperty = appliedPropertyRef.current;
    if (previousProperty !== null && previousProperty !== property) {
      (el.style as unknown as Record<string, string>)[previousProperty] = '';
    }
    _applyValue(el, v, property, template);
    appliedPropertyRef.current = property;
  }, []);

  // onChange publishes the current pose synchronously before paint.
  useIsoLayoutEffect(() => mv.onChange(write), [mv, write]);

  // Drive animation on target change (velocity preserved). reduced-motion snaps
  // via snapTo — NOT a bare DOM write: snapTo stops any live run and resyncs the
  // MotionValue's value/velocity, so a still-running spring can't clobber the snap
  // and a later non-reduced retarget springs from the snapped value, not stale
  // state. snapTo emits → subscription writes the DOM. Parity with lit/vue.
  useIsoLayoutEffect(() => {
    if (prefersReducedMotion()) {
      mv.snapTo(target);
      void reducedMotionMode; // mode changes caller CSS, not binding behaviour
    } else {
      mv.setTarget(target);
    }
  }, [target, reducedMotionMode, mv]);

  // A projection-only change does not emit a frame, even at rest.
  useIsoLayoutEffect(() => {
    write(projection.current.mv.value);
  }, [property, template, write]);

  // Stable ref callback: records the element and, on attach, writes the CURRENT
  // value immediately. The write matters for late/conditional attach (e.g.
  // `{shown && <div ref={ref} />}`): the layout effect's initial write no-ops
  // when no element is mounted yet, so without this the element would appear
  // unstyled (missing its `from`/current value) until the next retarget/frame.
  // Idempotent with the layout-effect write; still no setState → zero renders.
  return useCallback(
    (el: HTMLElement | null) => {
      if (el === null) appliedPropertyRef.current = null;
      elRef.current = el;
      if (el !== null) write(projection.current.mv.value);
    },
    [write],
  );
}

// ─── useReducedMotion (#104) ───────────────────────────────────────────────

/**
 * Resolve the matchMedia seam: explicit arg, else the browser's, else undefined
 * (SSR/Node — no window). Injectable for deterministic tests (repo law: no jsdom
 * for unit-level determinism).
 */
function _resolveMatchMedia(
  mm: ((q: string) => MediaQueryList) | undefined,
): ((q: string) => MediaQueryList) | undefined {
  if (typeof mm === 'function') return mm;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia.bind(window);
  }
  return undefined;
}

const _REDUCE_QUERY = '(prefers-reduced-motion: reduce)';

/**
 * Reactively reflect the system `prefers-reduced-motion: reduce` preference,
 * re-rendering the component when the user toggles it mid-session.
 *
 * Built on `useSyncExternalStore`, so it is hydration-safe: the server snapshot
 * is always `false` (matching SSR markup — no media query on the server), and
 * the real client value is read after commit. The reactive subscription REUSES
 * `../a11y` `createMotionConfig` (system matchMedia 'change' listener + legacy
 * `addListener` fallback + leak-safe `destroy()`) — no duplicated listener wiring.
 *
 * SSR/Node-safe: returns `false` when there is no `matchMedia`. Thin: owns no
 * physics/tokens/scheduler.
 *
 * @param matchMedia - Injectable matchMedia seam (default: `window.matchMedia`).
 *   Pass a STABLE reference (or omit it): a freshly-allocated function each render
 *   makes `useSyncExternalStore` tear down and re-create the subscription every
 *   render (wasteful churn — not a leak or loop). Omitting it uses the stable
 *   browser seam.
 * @returns `true` when reduced motion is preferred, else `false`.
 *
 * @example
 * ```tsx
 * function Fade({ show }: { show: boolean }) {
 *   const reduced = useReducedMotion();
 *   const ref = useMotionStyle({ target: show ? 1 : 0, property: 'opacity', from: 0 });
 *   return <div ref={ref} />; // reduced ? мгновенно : пружиной (см. useMotionStyle)
 * }
 * ```
 */
export function useReducedMotion(matchMedia?: (q: string) => MediaQueryList): boolean {
  // Subscribe via a11y config (reuses the change-listener machinery + destroy).
  const subscribe = useCallback(
    (onStoreChange: () => void): (() => void) => {
      const mm = _resolveMatchMedia(matchMedia);
      if (mm === undefined) return () => {};
      const cfg = createMotionConfig({ reducedMotion: 'system', matchMedia: mm });
      const unsub = cfg.onChange(() => onStoreChange());
      return () => {
        unsub();
        cfg.destroy();
      };
    },
    [matchMedia],
  );

  // Snapshot is a PURE read (no listener added) so it is safe during render.
  const getSnapshot = useCallback((): boolean => {
    const mm = _resolveMatchMedia(matchMedia);
    if (mm === undefined) return false;
    try {
      return mm(_REDUCE_QUERY).matches === true;
    } catch {
      return false;
    }
  }, [matchMedia]);

  // Hydration: server (and the initial hydrating client render) sees `false`,
  // matching the server markup; the real value lands after commit.
  const getServerSnapshot = (): boolean => false;

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
