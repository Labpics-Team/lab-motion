import { solveSpring } from '../internal/solver.js';
import { DEFAULT_SPRING } from '../internal/motion-defaults.js';
import { resolveSpring } from '../internal/resolve-spring.js';
import { MotionParamError } from '../errors.js';
import type { MotionSpring } from '../internal/types.js';
import { DEFAULT_TOLERANCE } from './curve.js';
import { failSpringCurveBudget, scratch, tryBuildSpringNodes } from './segmenter.js';

const fields: readonly (keyof MotionSpring)[] = ['mass', 'stiffness', 'damping', 'response', 'bounce'];

// В отличие от живого контроллера CSS читает физические коэффициенты один раз.
function cssSpring(input: MotionSpring = DEFAULT_SPRING) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    Object.keys(input).some(key => !fields.includes(key as keyof MotionSpring))) {
    throw new MotionParamError('LM088: mass/stiffness/damping or response/bounce');
  }
  const params: Record<string, number> = {};
  for (const key of fields) {
    const value = input[key];
    if (value !== undefined) params[key] = value;
  }
  return resolveSpring(params);
}

/**
 * Длительность и кривая для CSS transition: `transform ${springCSS({ response: 420, bounce: .2 })}`.
 * response в миллисекундах задаёт период, а длительность определяется затуханием.
 * Вместо response и bounce можно передать mass, stiffness и damping.
 */
export function springCSS(input?: MotionSpring): string {
  const params = cssSpring(input);
  const w = Math.sqrt(params.stiffness / params.mass);
  const [samples, horizon] = tryBuildSpringNodes(params, 0, DEFAULT_TOLERANCE) ?? failSpringCurveBudget();
  // Энергия убывает даже при перелёте. Любой следующий отскок укладывается в допуск.
  let lo = 0, hi = horizon;
  for (let i = 0; i < 16; i++) {
    const t = (lo + hi) / 2;
    const { value, velocity } = solveSpring(params, t, 0, scratch);
    if (Math.hypot(1 - value, velocity / w) > DEFAULT_TOLERANCE / 2) lo = t;
    else hi = t;
  }
  const time = hi * 1000;
  const ms = time < 100 ? +time.toPrecision(3) : Math.ceil(time);
  // Используем ту же сетку, что и у WAAPI. Для CSS можно пропустить начальную
  // касательную и обрезать невидимый хвост в шкале напечатанных миллисекунд.
  const digits = Math.ceil(Math.log10(w * ms / 100));
  let stops = '0';
  for (let i = 4; i < samples.length - 2; i += 2) {
    const percent = +(samples[i]! * horizon * 1000 / ms).toFixed(digits);
    if (percent >= 100) break;
    stops += `,${+samples[i + 1]!.toFixed(3)} ${percent}%`;
  }
  return `${ms}ms linear(${stops.replace(/\b0\./g, '.')},1)`;
}
