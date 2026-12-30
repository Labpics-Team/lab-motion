import { DEFAULT_DURATION_MS, DEFAULT_SPRING, STANDARD_EASING_COORDS } from '../internal/motion-defaults.js';
import { cubicBezierUnchecked } from '../internal/cubic-bezier.js';
import { responseSpring } from '../internal/resolve-spring.js';
import { validateSpringForFrameLoop, type SpringParams } from '../spring.js';
import type { MotionOptions, MotionProperties, MotionScalar, MotionSpring, MotionResult } from './types.js';

export class MotionError extends Error {
  constructor(message: string) { super(message); this.name = 'MotionError'; }
}
export function failMotion(message: string): never { throw new MotionError(message); }
export const MAX_CHANNELS = 100_000;
export const FINISHED: MotionResult = /* @__PURE__ */ Object.freeze({ status: 'finished' as const });
export const STOPPED: MotionResult = /* @__PURE__ */ Object.freeze({ status: 'stopped' as const });
const linear = (t: number): number => t;
type Curve = readonly [Timing['_ease'], string];
function curve(points: readonly number[]): Curve {
  return [cubicBezierUnchecked(points[0]!, points[1]!, points[2]!, points[3]!), `cubic-bezier(${points})`];
}
const EASES: Readonly<Record<string, readonly number[]>> = {
  standard: STANDARD_EASING_COORDS, ease: [.25, .1, .25, 1],
  'ease-in': [.42, 0, 1, 1], 'ease-out': [0, 0, .58, 1], 'ease-in-out': [.42, 0, .58, 1],
};
// Отдельный ключ для неявной кривой: authoredTiming заменяет только её.
const curves: Record<string, Curve> = /* @__PURE__ */ Object.create(null);

export function number(value: unknown, name: string, minimum: number = -Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum)
    failMotion(`${name}: нужно конечное число${minimum === -Infinity ? '' : ` ≥ ${minimum}`}`);
  return value;
}
export function record(value: unknown, name: string, keys?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) failMotion(`${name}: нужен объект`);
  if (keys) for (const key of Object.keys(value)) if (!keys.includes(key)) failMotion(`${name}: неизвестное поле ${key}`);
  return value as Record<string, unknown>;
}
export function snapshot<T>(input: readonly T[], name: string, minimum = 0): T[] {
  const length = Array.isArray(input) ? input.length : -1;
  if (!Number.isSafeInteger(length) || length < minimum || length > MAX_CHANNELS)
    failMotion(`${name}: нужен массив длиной ${minimum}…${MAX_CHANNELS}`);
  const result: T[] = new Array(length);
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(input, i)) failMotion(`${name}: пропущено значение ${i}`);
    result[i] = input[i]!;
  }
  return result;
}

/** Внутренний снимок: пользовательские getters больше не читаются исполнителем. */
export interface Timing {
  readonly _spring: SpringParams | undefined;
  readonly _duration: number | undefined;
  readonly _ease: (progress: number) => number;
  readonly _cssEase: string | undefined;
  readonly _delay: number;
  readonly _stagger: number;
  readonly _times: readonly number[] | undefined;
  readonly _reduced: boolean;
}

export function physics(input: MotionSpring | undefined): SpringParams {
  if (input === undefined) return DEFAULT_SPRING;
  const source = record(input, 'spring', ['mass', 'stiffness', 'damping', 'response', 'bounce']);
  const { mass, stiffness, damping, response, bounce } = source;
  let result: SpringParams;
  if (mass !== undefined || stiffness !== undefined || damping !== undefined) {
    if (response !== undefined || bounce !== undefined) failMotion('spring: mass/stiffness/damping или response/bounce');
    result = { mass: number(mass, 'mass', Number.MIN_VALUE), stiffness: number(stiffness, 'stiffness', Number.MIN_VALUE), damping: number(damping, 'damping', Number.MIN_VALUE) };
  } else {
    const period = number(response === undefined ? 320 : response, 'response', Number.MIN_VALUE);
    const b = number(bounce === undefined ? 0 : bounce, 'bounce', 0);
    if (b >= 1) failMotion('bounce < 1');
    result = responseSpring(period, b);
  }
  validateSpringForFrameLoop(result);
  return result;
}

export function timing(input: MotionOptions | undefined): Timing {
  const source = input === undefined ? {} : record(input, 'options',
    ['spring', 'duration', 'ease', 'delay', 'stagger', 'times', 'reducedMotion']);
  const { spring, duration, ease, delay, stagger, times, reducedMotion } = source;
  if (spring !== undefined && (duration !== undefined || ease !== undefined))
    failMotion('Задайте spring или duration/ease');
  if (reducedMotion !== undefined && reducedMotion !== 'user' && reducedMotion !== 'always')
    failMotion('reducedMotion: user|always');
  let easeFunction: Timing['_ease'], _cssEase: string | undefined;
  if (ease === 'linear') { easeFunction = linear; _cssEase = ease; }
  else if (typeof ease === 'function') easeFunction = ease as Timing['_ease'];
  else if (ease === undefined || typeof ease === 'string' && Object.hasOwn(EASES, ease)) {
    [easeFunction, _cssEase] = curves[ease ?? ''] ??= curve(EASES[ease ?? 'standard']!);
  } else {
    const values = snapshot(ease as readonly number[], 'ease', 4);
    if (values.length !== 4) failMotion('ease: нужны 4 координаты');
    values.forEach((v, i) => number(v, `ease[${i}]`));
    if (values[0]! < 0 || values[0]! > 1 || values[2]! < 0 || values[2]! > 1)
      failMotion('ease: X вне [0,1]');
    [easeFunction, _cssEase] = curve(values);
  }
  const stops = times === undefined ? undefined : snapshot(times as readonly number[], 'times', 2);
  if (stops) for (let i = 0; i < stops.length; i++) {
    const stop = number(stops[i], `times[${i}]`, 0);
    if (stop > 1 || (i === 0 ? stop !== 0 : stop <= stops[i - 1]!) || i === stops.length - 1 && stop !== 1)
      failMotion('times: рост в [0,1]');
  }
  return {
    _spring: duration !== undefined || ease !== undefined ? undefined : physics(spring as MotionSpring | undefined),
    _duration: duration === undefined ? ease !== undefined ? DEFAULT_DURATION_MS : undefined : number(duration, 'duration', 0),
    _ease: easeFunction, _cssEase, _delay: number(delay ?? 0, 'delay', 0), _stagger: number(stagger ?? 0, 'stagger', 0),
    _times: stops, _reduced: reducedMotion === 'always',
  };
}

/** Авторская траектория выбирает собственные defaults без повторного чтения опций. */
export function authoredTiming(clock: Timing): Timing {
  if (clock._ease !== curves['']?.[0]) return clock;
  return { ...clock,
    _spring: clock._spring === DEFAULT_SPRING ? undefined : clock._spring,
    _duration: clock._spring === DEFAULT_SPRING ? DEFAULT_DURATION_MS : clock._duration,
    _ease: linear,
    _cssEase: 'linear',
  };
}

export function isVariable(value: MotionScalar): value is string {
  return typeof value === 'string' && /^var\(/i.test(value.trim());
}

export interface PropertyInput { readonly _key: string; readonly _values: readonly MotionScalar[]; readonly _authored: boolean; readonly _literal: boolean }
export function properties(input: MotionProperties): PropertyInput[] {
  const source = record(input, 'properties');
  const keys = Object.keys(source);
  if (keys.length > MAX_CHANNELS) failMotion('Лимит свойств');
  const result: PropertyInput[] = [];
  const declared = keys.length > 1 ? new Set<string>() : undefined;
  let count = 0;
  for (const key of keys) {
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype' || key === 'transform')
      failMotion(`Недопустимое свойство ${key}`);
    const value = source[key], authored = Array.isArray(value);
    const values = authored ? snapshot(value, key, 2) : [value];
    let literal = true;
    for (const entry of values) {
      if (typeof entry !== 'string') number(entry, key);
      literal &&= !isVariable(entry);
    }
    const width = key === 'scale' ? 2 : 1;
    count += values.length * width;
    if (count > MAX_CHANNELS) failMotion('Лимит значений');
    let name = key;
    if (!key.startsWith('--') && /[A-Z]/.test(key)) name = key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    if (/^(scale|skew)-[xy]$/.test(name)) name = name.slice(0, -2) + name.slice(-1).toUpperCase();
    for (let i = 0; i < width; i++) {
      const channel = width === 1 ? name : i ? 'scaleY' : 'scaleX';
      if (declared?.has(channel)) failMotion(`Свойство ${channel} задано несколько раз`);
      declared?.add(channel);
      result.push({ _key: channel, _values: values as MotionScalar[], _authored: authored, _literal: literal });
    }
  }
  return result;
}
