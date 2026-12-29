import { MotionParamError } from '../errors.js';
import { DEFAULT_SPRING } from '../internal/motion-defaults.js';
import { resolveSpring } from '../internal/resolve-spring.js';
import { solveSpring } from '../internal/solver.js';
import { MotionError } from '../motion/model.js';
import type { MotionSpring } from '../motion/types.js';
import { DEFAULT_TOLERANCE } from './curve.js';
import { roundShortest } from './format.js';
import { failSpringCurveBudget, tryBuildSpringNodes } from './segmenter.js';

/**
 * Длительность и кривая для CSS transition: `transform ${springCSS({ response: 420, bounce: .2 })}`.
 * response в миллисекундах задаёт период, а длительность определяется затуханием.
 * Вместо response и bounce можно передать mass, stiffness и damping.
 */
export function springCSS(input: MotionSpring): string {
  if (input === undefined) input = DEFAULT_SPRING;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new MotionError('spring');
  // Считываем известные параметры один раз. Чужие getters не вызываем.
  const source: Partial<Record<keyof MotionSpring, number>> = {};
  for (const key of Object.keys(input) as (keyof MotionSpring)[]) {
    if (!['mass', 'stiffness', 'damping', 'response', 'bounce'].includes(key)) throw new MotionError(key);
    const value = input[key];
    if (value !== undefined) source[key] = value;
  }
  // CSS различает ошибку опций и превышение допустимой длительности.
  let params;
  try {
    params = resolveSpring(source as MotionSpring);
  } catch (error) {
    if (!(error instanceof MotionParamError) || (error.code === 'LM091' && source.damping !== 0)) throw error;
    throw new MotionError(error.message);
  }
  const [samples, horizon] = tryBuildSpringNodes(params, 0, DEFAULT_TOLERANCE) ?? failSpringCurveBudget();
  const omega = Math.sqrt(params.stiffness / params.mass);

  // Энергия убывает даже при перелёте: hypot(1-x, v/ω) ограничивает все будущие
  // отклонения. Половину допуска оставляем на последнюю хорду до единицы.
  const sample = { value: 0, velocity: 0 };
  let lo = 0, hi = horizon;
  for (let i = 0; i < 16; i++) {
    const t = (lo + hi) / 2;
    const { value, velocity } = solveSpring(params, t, 0, sample);
    if (Math.hypot(1 - value, velocity / omega) > DEFAULT_TOLERANCE / 2) lo = t;
    else hi = t;
  }
  const ms = hi < .1 ? Number((hi * 1000).toPrecision(3)) : Math.ceil(hi * 1000);

  // |v| ≤ ω. Округление времени, как и прогресса, сдвигает точку не более
  // чем на .0005. Считаем проценты от напечатанных мс, не растягивая кривую.
  const digits = Math.ceil(Math.log10(omega * ms / 100));
  let stops = '0';
  // Первые две пары задают нулевую касательную для перехвата, в CSS достаточно старта.
  for (let i = 4; i < samples.length; i += 2) {
    const percent = roundShortest(samples[i] * horizon * 1000 / ms, digits);
    if (Number(percent) >= 100) break;
    stops += `,${roundShortest(samples[i + 1], 3)} ${percent}%`;
  }
  return `${ms}ms linear(${stops.replace(/\b0\./g, '.')},1)`;
}
