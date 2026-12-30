/** React 18+ bindings. React owns commits; the engine owns every frame. */
import {
  createContext, createElement, useCallback, useContext, useEffect, useInsertionEffect,
  useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactElement, type ReactNode,
} from 'react';
import type { MotionValue, MotionValueOptions, RequestFrameFn } from '../motion-value.js';
import type { MotionValue as AppValue } from '../motion/value.js';
import type { DomProjectionControls } from '../projection/dom.js';
import { createBoundValue } from '../internal/binding-value.js';
import { renderTemplateValue } from '../internal/template.js';
import { createMotionConfig, type MotionConfigOptions } from '../a11y/index.js';

type SpringOptions = MotionValueOptions['spring'] & Pick<MotionValueOptions, 'clamp'>;
const DEFAULT_SPRING: SpringOptions = { mass: 1, stiffness: 200, damping: 20 };
const useCommit = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

export interface MotionConfigProps extends MotionConfigOptions {
  children?: ReactNode;
  spring?: SpringOptions;
  requestFrame?: RequestFrameFn;
}
const Defaults = /* @__PURE__ */ createContext<MotionConfigProps>({});

/** Nested providers inherit omitted settings. A local spring replaces the whole model. */
export function MotionConfig({ children, spring, requestFrame, reducedMotion, matchMedia }: MotionConfigProps): ReactElement {
  const parent = useContext(Defaults);
  const value = useMemo(() => ({
    spring: spring ?? parent.spring,
    requestFrame: requestFrame ?? parent.requestFrame,
    reducedMotion: reducedMotion ?? parent.reducedMotion,
    matchMedia: matchMedia ?? parent.matchMedia,
  }), [parent, spring, requestFrame, reducedMotion, matchMedia]);
  return createElement(Defaults.Provider, { value }, children);
}

// One system listener for the whole tree, acquired only after commit. Keep explicit
// media sources independent (e.g. iframes). No subscriptions during SSR/render.
type Media = NonNullable<MotionConfigOptions['matchMedia']>;
const browserMedia: Media = query => window.matchMedia(query);
const stores = /* @__PURE__ */ new WeakMap<Media, { config: ReturnType<typeof createMotionConfig>; count: number }>();
function subscribe(media: Media | undefined, notify: () => void): () => void {
  if (!media) return () => {};
  let store = stores.get(media);
  if (!store) {
    store = { config: createMotionConfig({ matchMedia: media }), count: 0 };
    stores.set(media, store);
  }
  store.count++;
  const off = store.config.onChange(notify);
  return () => {
    off();
    if (!--store.count) {
      stores.delete(media);
      store.config.destroy();
    }
  };
}

/** Server snapshot is false for system media. Explicit policies apply even on the server. */
export function useReducedMotion(matchMedia?: Media): boolean {
  const defaults = useContext(Defaults);
  const mode = defaults.reducedMotion ?? 'system';
  const browser = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? browserMedia : undefined;
  const media = mode === 'system' ? matchMedia ?? defaults.matchMedia ?? browser : undefined;
  const listen = useCallback((notify: () => void) => subscribe(media, notify), [media]);
  const fallback = () => mode === 'always';
  return useSyncExternalStore(listen, () => {
    try { return media ? media('(prefers-reduced-motion: reduce)').matches === true : fallback(); }
    catch { return false; }
  }, fallback);
}

/** Imperative spring. Replacing its settings preserves the displayed position and velocity. */
export function useMotionValue(initial: number, spring?: SpringOptions, requestFrame?: RequestFrameFn): MotionValue {
  const defaults = useContext(Defaults);
  spring ??= defaults.spring ?? DEFAULT_SPRING;
  requestFrame ??= defaults.requestFrame;
  const current = useRef<MotionValue | null>(null);
  const mv = useMemo(() => createBoundValue({
    initial: current.current?.value ?? initial,
    initialVelocity: current.current?.velocity,
    spring,
    clamp: spring.clamp,
    requestFrame,
  }), [spring.response, spring.bounce, spring.clamp, spring.mass, spring.stiffness, spring.damping, requestFrame]);
  // Commit ownership before refs attach, without destroying the value on StrictMode effect replay.
  useInsertionEffect(() => {
    current.current = mv;
    return () => mv.destroy();
  }, [mv]);
  return mv;
}

export interface SpringValueOptions {
  target: number;
  /** Initial pose only. Defaults to the first target. */
  from?: number;
  spring?: SpringOptions;
  /** Both modes snap numerically. Supply a CSS transition for a fade. */
  reducedMotionMode?: 'instant' | 'fade';
  requestFrame?: RequestFrameFn;
}

/** One declarative spring for any number of styles, without rendering on frames. */
export function useSpringValue({ target, from, spring, requestFrame }: SpringValueOptions): MotionValue {
  const mv = useMotionValue(from ?? target, spring, requestFrame);
  const reduced = useReducedMotion();
  useCommit(() => {
    if (reduced) mv.snapTo(target);
    else mv.setTarget(target);
  }, [mv, target, reduced]);
  return mv;
}

/** Render value: use when JSX itself depends on the animated number. */
export function useSpring(
  target: number, spring?: SpringOptions, reducedMotionMode: 'instant' | 'fade' = 'instant', requestFrame?: RequestFrameFn,
): number {
  const [value, setValue] = useState(target);
  const mv = useSpringValue({ target, spring, reducedMotionMode, requestFrame });
  useCommit(() => mv.onChange(setValue), [mv]);
  return value;
}

/** Read-only projection. As with a spring, onChange immediately delivers the current pose. */
export type MotionSignal = Pick<MotionValue, 'value' | 'onChange'>;
type Source = MotionSignal | Pick<AppValue, 'get' | 'subscribe'>;

function observe(source: Source, write: (value: number) => void): () => void {
  if ('onChange' in source) return source.onChange(write);
  write(source.get());
  return source.subscribe(write);
}

/** Lazy, synchronous projection. No second spring, listener or clock while unused. */
export function useTransform(source: Source, map: (value: number) => number): MotionSignal {
  return useMemo(() => ({
    get value() { return map('value' in source ? source.value : source.get()); },
    onChange: (write: (value: number) => void) => observe(source, value => write(map(value))),
  }), [source, map]);
}

/** Analytical spring velocity in units per second, including the final zero. */
export function useVelocity(source: MotionValue): MotionSignal {
  return useTransform(source, useCallback(() => source.velocity, [source]));
}

type Binding = (() => void) | { dispose(): void } | { stop(): void } | { cancel(): void };
/** Attach a pointer binding, playback or subscription to the actual node, not the parent lifetime. */
export function useMotionRef<T extends Element = HTMLElement>(attach: (node: T) => Binding): (node: T | null) => void {
  return useMemo(() => {
    let active: Binding | undefined;
    return (node: T | null) => {
      const old = active;
      active = undefined;
      if (old) {
        if (typeof old === 'function') old();
        else if ('dispose' in old) old.dispose();
        else if ('stop' in old) old.stop();
        else old.cancel();
      }
      if (node) active = attach(node);
    };
  }, [attach]);
}

function write(style: CSSStyleDeclaration, property: string, text: string): void {
  if (property.includes('-')) style.setProperty(property, text);
  else (style as unknown as Record<string, string>)[property] = text;
}

/** Effect binding for a spring, derived signal, or the root package's value(). */
export function useStyle(source: Source, property = 'opacity', template = '{v}'): (node: HTMLElement | null) => void {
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
  useCommit(() => observe(source, paint), [source, property, template, paint]);
  return useCallback(node => {
    element.current = node;
    const { source } = binding.current;
    if (node) paint('value' in source ? source.value : source.get());
  }, [paint]);
}

export interface MotionStyleOptions extends SpringValueOptions {
  property?: string;
  template?: string;
}

/** Single-property shortcut. Attach the stable returned ref to the animated element. */
export function useMotionStyle(options: MotionStyleOptions): (node: HTMLElement | null) => void {
  return useStyle(useSpringValue(options), options.property, options.template);
}

/** Keep children mounted until the current exit finishes. Re-entry invalidates a stale completion. */
export function usePresence(visible: boolean, exit: Pick<MotionValue, 'finished'>): boolean {
  const [mounted, setMounted] = useState(visible);
  useCommit(() => {
    if (visible) return setMounted(true);
    if (!mounted) return;
    let current = true;
    void exit.finished.then(result => {
      if (current && result.status === 'finished') setMounted(false);
    });
    return () => { current = false; };
  }, [visible, mounted, exit]);
  return visible || mounted;
}

/** Capture before updating React state, project on the next commit and cancel on teardown. */
export function useProjection(projector: DomProjectionControls): DomProjectionControls['capture'] {
  const pending = useRef(false);
  useCommit(() => () => {
    pending.current = false;
    projector.cancel();
  }, [projector]);
  useCommit(() => {
    if (pending.current) {
      pending.current = false;
      projector.play();
    }
  });
  return useCallback(elements => {
    projector.capture(elements);
    pending.current = true;
  }, [projector]);
}
