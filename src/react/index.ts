/** React 18+ bindings. Components render only when subscribed to a numeric value. */
import {
  useCallback, useEffect, useInsertionEffect,
  useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import type { MotionValue, RequestFrameFn } from '../motion-value.js';
import { createBoundValue, DEFAULT_SPRING, springInputs, type SpringOptions } from '../internal/binding-value.js';
import { renderTemplateValue } from '../internal/template.js';
import { createMotionConfig } from '../a11y/index.js';

const useCommit = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Imperative spring. Set a target with mv.setTarget(next, event.timeStamp).
 * New spring settings or a new clock preserve the current position and velocity.
 * For bounded values such as opacity, pass { response: 360, bounce: .3, clamp: true }.
 */
export function useMotionValue(initial: number, spring?: SpringOptions, requestFrame?: RequestFrameFn): MotionValue {
  spring ??= DEFAULT_SPRING;
  const current = useRef<MotionValue | null>(null);
  const mv = useMemo(() => createBoundValue({
    initial: current.current?.value ?? initial,
    initialVelocity: current.current?.velocity,
    spring,
    requestFrame,
  }), [...springInputs(spring), requestFrame]);
  // Commit ownership before refs attach, without destroying the value on StrictMode effect replay.
  useInsertionEffect(() => {
    current.current = mv;
    return () => mv.destroy();
  }, [mv]);
  return mv;
}

interface SpringValueOptions {
  /** A change of target keeps the current velocity. */
  target: number;
  /** Initial pose only. Defaults to the first target. */
  from?: number;
  /** response in milliseconds and bounce, or physical parameters. */
  spring?: SpringOptions;
  /** Both modes snap numerically. Supply a CSS transition for a fade. */
  reducedMotionMode?: 'instant' | 'fade';
  /** Optional scheduler that supplies frame timestamps in milliseconds. */
  requestFrame?: RequestFrameFn;
}

/** Both bindings observe and update the very same kind of spring on commit. */
function useSpringValue({ target, from, spring, requestFrame }: SpringValueOptions): MotionValue {
  const mv = useMotionValue(from ?? target, spring, requestFrame);
  const reduced = useReducedMotion();
  useCommit(() => {
    if (reduced) mv.snapTo(target);
    else mv.setTarget(target);
  }, [mv, target, reduced]);
  return mv;
}

/**
 * Animate a number used in JSX. A system request for reduced motion snaps to the target.
 * For direct CSS writes without renders on each frame, use useMotionStyle.
 */
export function useSpring(
  target: number, spring?: SpringOptions, reducedMotionMode: 'instant' | 'fade' = 'instant', requestFrame?: RequestFrameFn,
): number {
  const [value, setValue] = useState(target);
  const mv = useSpringValue({ target, spring, reducedMotionMode, requestFrame });
  useCommit(() => mv.onChange(setValue), [mv]);
  return value;
}

function write(style: CSSStyleDeclaration, property: string, text: string): void {
  if (property.includes('-')) style.setProperty(property, text);
  else (style as unknown as Record<string, string>)[property] = text;
}

/** The ref may be attached to a different node between frames. Paint its current pose on attachment. */
function useStyle(source: MotionValue, property = 'opacity', template = '{v}'): (node: HTMLElement | null) => void {
  const element = useRef<HTMLElement | null>(null);
  const binding = useRef({ source, property, template });
  const paint = useCallback((v: number) => {
    const { property, template } = binding.current;
    if (element.current && Number.isFinite(v)) write(element.current.style, property, renderTemplateValue(template, v));
  }, []);
  useInsertionEffect(() => {
    if (element.current && binding.current.property !== property) write(element.current.style, binding.current.property, '');
    binding.current = { source, property, template };
  }, [source, property, template]);
  useCommit(() => source.onChange(paint), [source, property, template, paint]);
  return useCallback(node => {
    element.current = node;
    const { source } = binding.current;
    if (node) paint(source.value);
  }, [paint]);
}

export interface MotionStyleOptions extends SpringValueOptions {
  /** CSS property. Defaults to opacity. */
  property?: string;
  /** The {v} placeholder receives the current number. Defaults to '{v}'. */
  template?: string;
}

/**
 * Writes directly into one style without rendering on each frame.
 *
 * @example
 * ```tsx
 * const ref = useMotionStyle({
 *   target: open ? 200 : 0, from: 0, spring: { response: 360, bounce: .3 },
 *   property: 'transform', template: 'translateX({v}px)',
 * });
 * return <div ref={ref} />;
 * ```
 */
export function useMotionStyle(options: MotionStyleOptions): (node: HTMLElement | null) => void {
  return useStyle(useSpringValue(options), options.property, options.template);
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
