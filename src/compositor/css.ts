import { solveSpring } from '../internal/solver.js';
import { physics } from '../motion/model.js';
import type { MotionSpring } from '../internal/types.js';
import { settleTimeAtRestUpperBound } from '../spring.js';
import { DEFAULT_TOLERANCE } from './curve.js';
import { baseGridSize, extendHorizon, springStep } from './segmenter.js';

/**
 * Длительность и кривая для CSS transition: `transform ${springCSS({ response: 420, bounce: .2 })}`.
 * response в миллисекундах задаёт период, а длительность определяется затуханием.
 * Вместо response и bounce можно передать mass, stiffness и damping.
 */
export function springCSS(input?: MotionSpring): string {
  const params = physics(input);
  const w = Math.sqrt(params.stiffness / params.mass), c = params.damping / params.mass;
  const tolerance = DEFAULT_TOLERANCE;
  const horizon = extendHorizon(params, tolerance, settleTimeAtRestUpperBound(params));
  const intervals = baseGridSize(params, horizon, tolerance);
  // Энергия убывает даже при перелёте. Обрезаем хвост лишь там, откуда
  // любой следующий отскок останется в пределах половины допуска.
  const sample = { value: 0, velocity: 0 };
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
