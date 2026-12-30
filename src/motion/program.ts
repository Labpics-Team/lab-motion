import { tryParseValue } from '../value/parse.js';
import { sampleSpringBasisUnchecked, type MutableSpringBasis } from '../internal/solver.js';
import { compileRestingSpringExecutionArtifactTupleUnchecked, type SpringExecutionArtifactTuple } from '../compositor/curve.js';
import { springStep, BASE_GRID_MAX, restingHorizon, requiredGridSize } from '../compositor/segmenter.js';
import { sampleSerializedSpringIntoUnchecked } from '../compositor/sample.js';
import { failMotion, number, type Timing } from './model.js';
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
export function transform(values: Readonly<Record<string, number>>, translationOnly = false): string {
  const translation = `translate(${values.x}px,${values.y}px)`;
  // Chromium rounds a lone translation in the computed matrix at tiny offsets.
  return translationOnly ? `${translation} scale(1)` : `${translation} rotate(${values.rotate}deg) skew(${values.skewX}deg,${values.skewY}deg) scale(${values.scaleX},${values.scaleY})`;
}

export interface Segment {
  readonly _at: number;
  readonly _end: number;
  readonly _unit: string;
  readonly _from: readonly number[];
  readonly _to: readonly number[];
  readonly _velocity: readonly number[];
  readonly _timing: Timing;
  /** До первого воспроизведения храним только допуск кривой из покоя. */
  _artifact: SpringExecutionArtifactTuple | number | undefined;
}
export interface Program {
  readonly _key: string;
  readonly _segments: readonly Segment[];
  readonly _duration: number;
  /** To-only identity, undefined for authored, null for composed timelines. */
  readonly _identity: readonly unknown[] | undefined | null;
}

function segment(from: Point, to: Point, velocity: readonly number[], timing: Timing, at: number, duration: number): Segment {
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
  let artifact: number | undefined;
  let length = duration;
  if (spring) {
    // Масштаб импульса v/ω измеряется в тех же единицах, что и путь.
    // Учитываем обе компоненты даже когда цель совпала с текущей позой.
    const amplitude = extent + speed / Math.sqrt(spring.stiffness / spring.mass);
    const tolerance = .001 / Math.ceil(amplitude / 50);
    const seconds = restingHorizon(spring, tolerance);
    if (!speed && requiredGridSize(spring, seconds, tolerance, 0) <= BASE_GRID_MAX) artifact = tolerance;
    length = seconds * 1000;
  }
  const end = at + length;
  if (!Number.isFinite(end) || length < 0 || length > 0 && end === at) failMotion('Непредставимая длительность');
  return { _at: at, _end: end, _unit: from._unit, _from: from._coordinates, _to: to._coordinates, _velocity: velocity, _timing: timing, _artifact: artifact };
}

export function program(key: string, from: Point, values: readonly MotionScalar[], authored: boolean, timing: Timing, initialVelocity: readonly number[], offset = 0): Program {
  const start = authored ? 1 : 0, count = values.length - start;
  const times = authored ? timing._times : undefined;
  if (times && times.length !== values.length) failMotion('times: другая длина');
  if (timing._spring && count > 1) failMotion('keyframes: задайте duration/ease');
  const _segments = new Array<Segment>(count);
  const duration = timing._duration ?? 0;
  let current = from;
  for (let i = 0; i < count; i++) {
    const next = point(key, values[i + start]!, current);
    const a = times?.[i] ?? i / count;
    const b = times?.[i + 1] ?? (i + 1) / count;
    _segments[i] = segment(current, next, i === 0 ? initialVelocity : zeroVelocity, timing,
      offset + timing._delay + a * duration, (b - a) * duration);
    current = next;
  }
  const last = _segments.at(-1)!;
  const _identity = authored ? undefined : [from._unit, ...last._to, timing._spring?.mass, timing._spring?.stiffness, timing._spring?.damping,
    timing._duration, timing._cssEase ?? timing._ease, timing._delay + offset];
  return { _key: key, _segments, _duration: last._end, _identity };
}

export function nativeEase(path: Program): string | undefined {
  if (path._identity === null || path._segments.length !== 1) return;
  const first = path._segments[0]!;
  if (first._unit === 'color') return;
  if (path._key === 'opacity' && !(Math.min(first._from[0]!, first._to[0]!) >= 0 && Math.max(first._from[0]!, first._to[0]!) <= 1)) return;
  return first._timing._spring ? materialize(first)?.[0] : first._timing._cssEase;
}

// The first consumer resolves a validated request; terminal samples never do.
export function materialize(seg: Segment): SpringExecutionArtifactTuple | undefined {
  const artifact = seg._artifact;
  return typeof artifact === 'number'
    ? seg._artifact = compileRestingSpringExecutionArtifactTupleUnchecked(seg._timing._spring!, artifact)
    : artifact;
}

// Отсутствующие координаты скорости означают ноль; внутренние сегменты не наследуют скорость.
export const zeroVelocity: readonly number[] = [];

const basis: MutableSpringBasis = { _value: 0, _valueV0: 0, _velocity: 0, _velocityV0: 0 };
const springSample = { value: 0, velocity: 0 };

// У двух осей один закон, но разные начальные скорости. Шаг ограничиваем
// худшей из двух энергий в пикселях, не деля скорость на остаток пути.
export interface Flight {
  _program: Program;
  _flight?: Float64Array;
}
export function turn(tracks: readonly Flight[], state: Record<string, number>): Keyframe[] | undefined {
  const a = tracks[0]!._program;
  const spring = a._segments[0]!._timing._spring!;
  const w = Math.sqrt(spring.stiffness / spring.mass), c = spring.damping / spring.mass;
  const duration = Math.max(a._duration, tracks.at(-1)!._program._duration) / 1000;
  const frames: Keyframe[] = [], points = tracks.map(() => [] as number[]);
  for (let t = 0; ; ) {
    const offset = t / duration;
    if (!(offset <= 1) || frames.length >= BASE_GRID_MAX) return;
    sampleSpringBasisUnchecked(spring, t, basis);
    let step = duration - t;
    for (let i = 0; i < tracks.length; i++) {
      const path = tracks[i]!._program, seg = path._segments[0]!;
      const x = seg._from[0]!, goal = seg._to[0]!, v = seg._velocity[0] ?? 0;
      const pos = x + (goal - x) * basis._value + v * basis._valueV0;
      const speed = (goal - x) * basis._velocity + v * basis._velocityV0;
      const done = t >= path._duration / 1000;
      if (done && !(Math.abs(pos - goal) <= .01)) return;
      if (!done) step = Math.min(step, path._duration / 1000 - t, springStep(w, c, pos, speed, .04, goal));
      const coordinate = state[path._key] = done ? goal : frames.length === 1 ? x + v * t : pos;
      if (t <= path._duration / 1000) points[i]!.push(done ? 100 : t * 100000 / path._duration, coordinate);
    }
    frames.push({ offset, transform: transform(state) });
    if (t === duration) break;
    if (!t) step /= 4;
    if (!(t + step > t)) return;
    t = Math.min(duration, t + step);
  }
  for (let i = 0; i < tracks.length; i++) tracks[i]!._flight = new Float64Array(points[i]!);
  return frames;
}

export function sample(program: Program, time: number, value: number[], velocity: number[], rate: number = 1, direct = false, flight?: Float64Array): string {
  const _segments = program._segments;
  // Terminal time selects the final segment through the same endpoint path.
  let end = _segments.length, at = time >= program._duration ? end - 1 : 0;
  while (at + 1 < end) {
    const middle = (at + end) >>> 1;
    if (time >= _segments[middle]!._at) at = middle;
    else end = middle;
  }
  const segment = _segments[at]!;
  const _elapsed = Math.max(0, time - segment._at), duration = segment._end - segment._at;
  if (time >= segment._end) {
    for (let i = 0; i < segment._to.length; i++) { value[i] = segment._to[i]!; velocity[i] = 0; }
    return segment._unit;
  }
  if (flight && _elapsed) {
    sampleSerializedSpringIntoUnchecked(flight, duration, _elapsed, 0, springSample);
    value[0] = springSample.value;
    velocity[0] = springSample.velocity * rate;
    return segment._unit;
  }
  let p = _elapsed ? Math.min(1, _elapsed / duration) : 0, dp = 0;
  const artifact = _elapsed && !direct && materialize(segment);
  if (artifact) {
    sampleSerializedSpringIntoUnchecked(artifact[1], duration, _elapsed, 0, springSample);
    p = springSample.value; dp = springSample.velocity;
  } else if (_elapsed && segment._timing._spring) {
    sampleSpringBasisUnchecked(segment._timing._spring, _elapsed / 1000, basis);
  } else if (_elapsed > 0 && p < 1) {
    const low = Math.max(0, p - 0.001), high = Math.min(1, p + 0.001);
    const ease = segment._timing._ease;
    dp = (ease(high) - ease(low)) * 1000 / ((high - low) * duration);
    p = ease(p);
  }
  number(p, 'easing'); number(dp, 'easing');
  for (let i = 0; i < segment._from.length; i++) {
    const a = segment._from[i]!, distance = segment._to[i]! - a;
    if (_elapsed === 0) { value[i] = a; velocity[i] = time < segment._at ? 0 : segment._velocity[i] ?? 0; }
    else if (segment._timing._spring && !artifact) {
      value[i] = a + distance * basis._value + (segment._velocity[i] ?? 0) * basis._valueV0;
      velocity[i] = distance * basis._velocity + (segment._velocity[i] ?? 0) * basis._velocityV0;
    } else { value[i] = a + distance * p; velocity[i] = distance * dp; }
    if (rate !== 1) velocity[i] = rate === 0 ? 0 : velocity[i]! * rate;
    number(value[i], 'value'); number(velocity[i], 'velocity');
  }
  return segment._unit;
}
