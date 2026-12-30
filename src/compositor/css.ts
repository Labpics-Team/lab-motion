import { solveSpring } from '../internal/solver.js';
import { MotionError } from '../motion/model.js';
import { DEFAULT_SPRING } from '../internal/motion-defaults.js';
import { resolveSpring } from '../internal/resolve-spring.js';
import { MotionParamError } from '../errors.js';
import type { MotionSpring } from '../internal/types.js';
import { DEFAULT_TOLERANCE } from './curve.js';
import { baseGridSize, restingHorizon, springStep } from './segmenter.js';

const fields: readonly (keyof MotionSpring)[] = ['mass', 'stiffness', 'damping', 'response', 'bounce'];

// В отличие от живого контроллера CSS читает физические коэффициенты один раз.
function cssSpring(input: MotionSpring = DEFAULT_SPRING) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new MotionError('spring: expected object');
  for (const key of Object.keys(input)) if (!fields.includes(key as keyof MotionSpring))
    throw new MotionError(`spring: unknown ${key}`);
  const params: Record<string, number> = {};
  for (const key of fields) {
    const value = input[key];
    if (value !== undefined) params[key] = value;
  }
  if (params.damping === 0) throw new MotionError('damping > 0');
  try { return resolveSpring(params); }
  catch (error) {
    // Ошибка преобразования допустимого периода (переполнение k, c) остаётся ошибкой физики.
    if (error instanceof MotionParamError && error.code !== 'LM091' &&
        (params.mass !== undefined || error.code !== 'LM089')) throw new MotionError(error.message);
    throw error;
  }
}

/**
 * Длительность и кривая для CSS transition: `transform ${springCSS({ response: 420, bounce: .2 })}`.
 * response в миллисекундах задаёт период, а длительность определяется затуханием.
 * Вместо response и bounce можно передать mass, stiffness и damping.
 */
export function springCSS(input?: MotionSpring): string {
  const params = cssSpring(input);
  const w = Math.sqrt(params.stiffness / params.mass), c = params.damping / params.mass;
  const tolerance = DEFAULT_TOLERANCE;
  const horizon = restingHorizon(params, tolerance);
  const intervals = baseGridSize(params, horizon, tolerance);
  const sample = { value: 0, velocity: 0 };
  // Энергия убывает даже при перелёте. Любой следующий отскок укладывается в допуск.
  let lo = 0, hi = horizon;
  for (let i = 0; i < 16; i++) {
    const t = (lo + hi) / 2;
    const { value, velocity } = solveSpring(params, t, 0, sample);
    if (Math.hypot(1 - value, velocity / w) > tolerance / 2) lo = t;
    else hi = t;
  }
  const time = hi * 1000;
  const ms = time < 100 ? +time.toPrecision(3) : Math.ceil(time);
  // У CSS нет перехвата: не нужны ни касательная для передачи скорости,
  // ни массив точек. Пишем до видимого конца сразу в шкале напечатанных мс.
  const digits = Math.ceil(Math.log10(w * ms / 100));
  let stops = '0';
  for (let t = horizon / intervals; t * 1000 < ms;) {
    const percent = +(t * 100000 / ms).toFixed(digits);
    if (percent >= 100) break;
    const { value, velocity } = solveSpring(params, t, 0, sample);
    stops += `,${+value.toFixed(3)} ${percent}%`;
    t += Math.max(horizon / intervals, springStep(w, c, value, velocity, tolerance));
  }
  return `${ms}ms linear(${stops.replace(/\b0\./g, '.')},1)`;
}
