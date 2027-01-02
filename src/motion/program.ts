import { tryParseValue } from '../value/parse.js';
import { sampleSpringBasisUnchecked, type MutableSpringBasis } from '../internal/solver.js';
import { springStep, BASE_GRID_MAX, restingHorizon } from '../compositor/segmenter.js';
import type { SpringParams } from '../spring.js';
import { failMotion, isVariable, number, type Timing } from './model.js';
import type { MotionScalar } from './types.js';

export const TRANSFORMS: Readonly<Record<string, number>> = { x: 0, y: 0, rotate: 0, skewX: 0, skewY: 0, scaleX: 1, scaleY: 1 };
export const isTransform = (key: string): boolean => Object.hasOwn(TRANSFORMS, key);
const PIXELS = /^(?:(?:min-|max-)?(?:width|height)|top|right|bottom|left|(?:margin|padding)(?:-.+)?|(?:row-|column-)?gap|border(?:-.+)?-width|border(?:-(?:top|bottom)-(?:left|right)|-(?:start|end)-(?:start|end))?-radius|font-size|letter-spacing|outline-(?:width|offset))$/;

export interface Point { readonly _coordinates: readonly number[]; readonly _unit: string }
export function point(key: string, input: MotionScalar, reference?: Point): Point {
  if (isTransform(key) || key === 'opacity') return { _coordinates: [number(input, key)], _unit: '' };
  const ast = tryParseValue(input);
  if (ast?.kind === 'unit') return { _coordinates: [ast.value], _unit: typeof input === 'number' && PIXELS.test(key) ? 'px' : ast.unit };
  if (ast?.kind === 'color') return { _coordinates: [ast.r * ast.r, ast.g * ast.g, ast.b * ast.b, ast.a], _unit: 'color' };
  if (ast?.kind === 'relative' && reference?._coordinates.length === 1 && (!ast.unit || ast.unit === reference._unit))
    return { _coordinates: [reference._coordinates[0]! + (ast.op === '+' ? ast.amount : -ast.amount)], _unit: reference._unit };
  failMotion(`${key}: не подходит ${input}`);
}
function colorChannel(value: number): number { return Math.sqrt(Math.max(0, Math.min(65025, value))); }

export function format(key: string, value: readonly number[], unit: string): string {
  if (unit === 'color') {
    return `rgba(${colorChannel(value[0]!)},${colorChannel(value[1]!)},${colorChannel(value[2]!)},${Math.max(0, Math.min(1, value[3]!))})`;
  }
  const n = key === 'opacity' ? Math.max(0, Math.min(1, value[0]!)) : value[0]!;
  return `${n}${unit}`;
}
export function translation(values: Readonly<Record<string, number>>): boolean {
  return !values.rotate && !values.skewX && !values.skewY && values.scaleX === 1 && values.scaleY === 1;
}
export function transform(values: Readonly<Record<string, number>>, xy = false): string {
  const move = `translate(${values.x}px,${values.y}px)`;
  return xy ? move : `${move} rotate(${values.rotate}deg) skew(${values.skewX}deg,${values.skewY}deg) scale(${values.scaleX},${values.scaleY})`;
}

export interface Segment {
  readonly _at: number;
  readonly _end: number;
  readonly _unit: string;
  readonly _from: readonly number[];
  readonly _to: readonly number[];
  readonly _velocity: readonly number[];
  readonly _timing: Timing;
  /** Live CSS endpoint. Numeric coordinates remain available to the sampler. */
  readonly _theme?: string;
  /** Допуск для всей траектории, включая вклад начальной скорости. */
  readonly _tolerance?: number;
}
export interface Program {
  readonly _key: string;
  readonly _segments: readonly Segment[];
  readonly _duration: number;
  /** Only a single implicit goal can adopt an existing trajectory. */
  readonly _identity: readonly unknown[] | undefined;
}

function segment(from: Point, to: Point, velocity: readonly number[], timing: Timing, at: number, duration: number, target?: MotionScalar): Segment {
  if (from._unit !== to._unit || from._coordinates.length !== to._coordinates.length)
    failMotion('Разные единицы from/to');
  const spring = timing._spring;
  let extent = 1, speed = 0;
  for (let i = 0; i < from._coordinates.length; i++) {
    const distance = number(to._coordinates[i]! - from._coordinates[i]!, 'from/to');
    if (spring) {
      extent = Math.max(extent, Math.abs(distance));
      speed = Math.max(speed, Math.abs(velocity[i] ?? 0));
    }
  }
  let tolerance: number | undefined;
  if (spring) {
    // v/ω измеряется в тех же единицах, что и путь, даже при нулевом пути.
    const amplitude = extent + speed / Math.sqrt(spring.stiffness / spring.mass);
    tolerance = .001 / Math.ceil(amplitude / 50);
    duration = restingHorizon(spring, tolerance) * 1000;
  }
  const end = at + duration;
  if (!Number.isFinite(end) || duration < 0 || duration > 0 && end === at) failMotion('Непредставимая длительность');
  const _theme = from._unit === 'color' && target !== undefined && isVariable(target) ? target : undefined;
  return { _at: at, _end: end, _unit: from._unit, _from: from._coordinates, _to: to._coordinates, _velocity: velocity, _timing: timing, _tolerance: tolerance, _theme };
}

export function program(key: string, from: Point, values: readonly MotionScalar[], authored: boolean, timing: Timing, initialVelocity: readonly number[], offset = 0, source?: readonly MotionScalar[]): Program {
  const start = authored ? 1 : 0, count = values.length - start;
  const times = authored ? timing._times : undefined;
  if (times && times.length !== values.length) failMotion('times: другая длина');
  if (timing._spring && count > 1) failMotion('keyframes: duration/ease');
  const _segments = new Array<Segment>(count);
  const duration = timing._duration ?? 0;
  let current = from;
  for (let i = 0; i < count; i++) {
    const next = point(key, values[i + start]!, current);
    const a = times?.[i] ?? i / count;
    const b = times?.[i + 1] ?? (i + 1) / count;
    _segments[i] = segment(current, next, i === 0 ? initialVelocity : zeroVelocity, timing,
      offset + timing._delay + a * duration, (b - a) * duration, source?.[i + start]);
    current = next;
  }
  const last = _segments.at(-1)!;
  const _identity = authored ? undefined : [last._theme ?? from._unit, ...last._to, timing._spring?.mass, timing._spring?.stiffness, timing._spring?.damping,
    timing._duration, timing._cssEase ?? timing._ease, last._at];
  return { _key: key, _segments, _duration: last._end, _identity };
}

export const zeroVelocity: readonly number[] = [];
const basis: MutableSpringBasis = { _value: 0, _valueV0: 0, _velocity: 0, _velocityV0: 0 };

// x = from + (to − from)·p + v·q. Одни и те же тройки [t, p, q]
// обслуживают любые направления, начальные скорости и перехваты.
export interface Flight {
  _spring: SpringParams;
  _tolerance: number;
  _duration: number;
  _points: number[];
  _ease?: string;
}
const flights: Flight[] = [];
export function materialize(seg: Segment): Flight | undefined {
  const spring = seg._timing._spring!, tolerance = seg._tolerance!;
  const { stiffness, mass, damping } = spring;
  for (const flight of flights) {
    const s = flight._spring;
    if (flight._tolerance === tolerance && s.mass === mass && s.stiffness === stiffness && s.damping === damping) return flight;
  }
  const w = Math.sqrt(stiffness / mass), c = damping / mass, duration = restingHorizon(spring, tolerance) * 1000;
  const points = [0, 0, 0];
  // Обе компоненты ограничены в одной шкале: p и ω·q. У первой
  // хорды сохраняем касательную, даже если цель в точке отпускания.
  for (let t = 0; ;) {
    sampleSpringBasisUnchecked(spring, t, basis);
    const step = Math.min(springStep(w, c, basis._value, basis._velocity, tolerance),
      springStep(w, c, w * basis._valueV0, w * basis._velocityV0, tolerance, 0));
    const next = t + (t ? step : step / 4);
    if (!(next > t) || points.length >= 3 * BASE_GRID_MAX) return;
    if (t) points.push(t * 1000, basis._value, basis._valueV0);
    else points.push(next * 1000, 0, next);
    t = t ? next : 2 * next;
    if (t * 1000 >= duration) break;
  }
  points.push(duration, 1, 0);
  const flight = { _spring: spring, _duration: duration, _tolerance: tolerance, _points: points };
  if (flights.length === 8) flights.shift();
  flights.push(flight);
  return flight;
}

function curve(flight: Flight, speed = 0, distance = 1): string {
  if (!speed && flight._ease) return flight._ease;
  const points = flight._points;
  let text = 'linear(0';
  for (let i = 3; i < points.length - 3; i += 3)
    text += `,${distance * points[i + 1]! + speed * points[i + 2]!} ${points[i]! * 100 / flight._duration}%`;
  text += `,${distance})`;
  if (!speed) flight._ease = text;
  return text;
}

export function nativeEase(path: Program): string | undefined {
  const seg = path._segments[0]!;
  if (!seg._timing._spring) return seg._timing._cssEase;
  const flight = materialize(seg);
  if (flight) return curve(flight);
}

/** One set of transform functions for the whole effect, including zero-angle poses. */
export function nativeFrames(tracks: readonly { _program: Program; _segment: Segment; _live: boolean }[], state?: Record<string, number>):
    [PropertyIndexedKeyframes, string, (Flight | undefined)[], number] | undefined {
  const first = tracks[0]!._program._segments, count = first.length, delay = first[0]!._at;
  let xy = state && translation(state);
  for (const { _program: path } of tracks) {
    xy &&= path._key === 'x' || path._key === 'y';
    if (path._segments.length !== count) return;
  }
  if (!state) for (const t of tracks) for (const seg of t._program._segments) {
    const a = seg._from[0]!, b = seg._to[0]!;
    if (Math.min(a, b) < 0 || Math.max(a, b) > 1) return;
  }
  function pose(segs: readonly Segment[], p: number, q?: number): string | number {
    if (!state) {
      const seg = segs[0]!, from = seg._from[0]!, to = seg._to[0]!;
      return q === undefined ? p ? to : from : from + (to - from) * p + (seg._velocity[0] ?? 0) * q;
    }
    for (let i = 0; i < tracks.length; i++) {
      const seg = segs[i]!, from = seg._from[0]!, to = seg._to[0]!;
      // Endpoints are already exact. Don't subtract and add a large origin again.
      state[tracks[i]!._program._key] = q === undefined ? p ? to : from : from + (to - from) * p + (seg._velocity[0] ?? 0) * q;
    }
    return transform(state, xy);
  }
  const times: number[] = [], values: (string | number)[] = [], eases: string[] = [], flights: (Flight | undefined)[] = [];
  const add = (segs: readonly Segment[], time: number, p: number, q: number | undefined, ease: string): void => {
    const value = pose(segs, p, q);
    // Соседние шаги делят границу; в её ULP-окрестности следующая кривая
    // стартует с того же места без дополнительного кадра.
    if (times.length && time <= times[times.length - 1]!) {
      values[values.length - 1] = value; eases[eases.length - 1] = ease; return;
    }
    times.push(time); values.push(value); eases.push(ease);
  };
  for (let s = 0; s < count; s++) {
    const segs = tracks.map(t => t._program._segments[s]!), start = segs[0]!;
    const at = start._at - delay, spring = start._timing._spring;
    for (const seg of segs) if (seg._at !== start._at || seg._timing._spring !== spring) return;
    if (!spring) {
      const ease = start._timing._cssEase;
      if (!ease) return;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]!;
        if (tracks[i]!._live || seg._timing._cssEase !== ease || seg._end !== start._end) return;
      }
      add(segs, at, 0, undefined, ease);
      add(segs, start._end - delay, 1, undefined, 'linear');
      flights.push(undefined);
      continue;
    }
    let longest = start, delta = 0, speed = 0, straight = true;
    for (const seg of segs) {
      if (seg._end > longest._end) longest = seg;
      const d = seg._to[0]! - seg._from[0]!, v = seg._velocity[0] ?? 0;
      // После умножения двух координат на общий прогресс определитель
      // может отличаться от нуля на несколько единиц последнего разряда.
      if (delta || speed) straight &&= Math.abs(d * speed - delta * v) <= 8 * Number.EPSILON * Math.abs(delta * v);
      else { delta = d; speed = v; }
    }
    const flight = materialize(longest);
    if (!flight) return;
    flights.push(flight);
    const end = at + flight._duration;
    if (!straight) {
      const points = flight._points;
      add(segs, at, 0, undefined, 'linear');
      for (let i = 3; i < points.length - 3; i += 3) add(segs, at + points[i]!, points[i + 1]!, points[i + 2]!, 'linear');
      add(segs, end, 1, undefined, 'linear');
      continue;
    }
    // При коротком остатке берём за ось сам импульс. linear() может
    // вернуться к нулю — точка отпускания тогда совпадает с целью.
    let impulse: number | undefined, distance = 1, ratio = speed;
    if (speed) {
      const w = Math.sqrt(spring.stiffness / spring.mass);
      if (delta && Math.abs(delta) >= Math.abs(speed) / w) ratio /= delta;
      else {
        if (!state) return;
        impulse = 1 / w;
        distance = delta / (speed / w);
        ratio = w;
      }
    }
    add(segs, at, 0, undefined, curve(flight, ratio, distance));
    add(segs, end, impulse ? 0 : 1, impulse, 'linear');
  }
  const duration = times[times.length - 1]!;
  if (!(duration > 0)) return;
  if (count === 1 && times.length === 2)
    return [state ? { transform: [values[0] as string, values[1] as string] } : { opacity: [values[0] as number, values[1] as number] },
      eases[0]!, flights, duration];
  const offset = times.map(t => t / duration);
  if (count === 1) return [{ offset, transform: values as string[] }, 'linear', flights, duration];
  return [state ? { offset, transform: values as string[], easing: eases } : { offset, opacity: values as number[], easing: eases },
    'linear', flights, duration];
}

export function sample(program: Program, time: number, value: number[], velocity: number[], rate: number = 1, flights?: readonly (Flight | undefined)[],
  theme?: { _p: number; _dp: number }): Segment {
  const _segments = program._segments;
  let end = _segments.length, at = time >= program._duration ? end - 1 : 0;
  while (at + 1 < end) {
    const middle = (at + end) >>> 1;
    if (time >= _segments[middle]!._at) at = middle;
    else end = middle;
  }
  const segment = _segments[at]!, flight = flights?.[at];
  const _elapsed = Math.max(0, time - segment._at), duration = segment._end - segment._at;
  if (time >= (flight ? segment._at + flight._duration : segment._end)) {
    for (let i = 0; i < segment._to.length; i++) { value[i] = segment._to[i]!; velocity[i] = 0; }
    if (segment._theme && theme) { theme._p = 1; theme._dp = 0; }
    return segment;
  }
  let p = _elapsed ? Math.min(1, _elapsed / duration) : 0, dp = 0;
  if (_elapsed && segment._timing._spring) {
    // Наследуем импульс пружины, а не среднюю скорость на хорде CSS.
    // Координата при этом остаётся той, которую показал браузер.
    sampleSpringBasisUnchecked(segment._timing._spring, _elapsed / 1000, basis);
    p = basis._value;
    dp = basis._velocity;
    if (flight) {
      const points = flight._points;
      let lo = 0, hi = points.length / 3 - 1;
      while (hi - lo > 1) {
        const mid = (hi + lo) >>> 1;
        if (points[mid * 3]! <= _elapsed) lo = mid; else hi = mid;
      }
      const i = lo * 3, fraction = (_elapsed - points[i]!) / (points[i + 3]! - points[i]!);
      p = points[i + 1]! + fraction * (points[i + 4]! - points[i + 1]!);
      basis._valueV0 = points[i + 2]! + fraction * (points[i + 5]! - points[i + 2]!);
    }
  } else if (_elapsed && p < 1) {
    if (segment._timing._cssEase === 'linear') dp = 1000 / duration;
    else {
      const low = Math.max(0, p - 0.001), high = Math.min(1, p + 0.001);
      const ease = segment._timing._ease;
      dp = (ease(high) - ease(low)) * 1000 / ((high - low) * duration);
      p = ease(p);
    }
  }
  number(p, 'easing'); number(dp, 'easing');
  for (let i = 0; i < segment._from.length; i++) {
    const a = segment._from[i]!, distance = segment._to[i]! - a, v = segment._velocity[i] ?? 0;
    if (!_elapsed) { value[i] = a; velocity[i] = time < segment._at ? 0 : v; }
    else if (segment._timing._spring) {
      value[i] = a + distance * p + v * basis._valueV0;
      velocity[i] = distance * dp + v * basis._velocityV0;
    } else { value[i] = a + distance * p; velocity[i] = distance * dp; }
    if (rate !== 1) velocity[i] = rate === 0 ? 0 : velocity[i]! * rate;
    number(value[i], 'value'); number(velocity[i], 'velocity');
  }
  if (segment._theme && theme) { theme._p = p; theme._dp = dp * rate; }
  return segment;
}

/** Replace just the target contribution; the initial velocity term stays intact. */
let relativeRGB: boolean | undefined;
export function themeColor(segment: Segment, value: readonly number[], p: number): string | undefined {
  if (relativeRGB ??= globalThis.CSS?.supports('color', 'rgb(from red sqrt(r * r) g b)')) {
    const base = (i: number) => value[i]! - p * segment._to[i]!;
    const rgb = ['r', 'g', 'b'].map((c, i) => `sqrt(clamp(0,${base(i)} + ${p} * ${c} * ${c},65025))`);
    return `rgb(from ${segment._theme} ${rgb.join(' ')} / calc(${base(3)} + ${p} * alpha))`;
  }
}
