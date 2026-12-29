import { MotionParamError } from '../errors.js';
import type { MotionSpring } from '../motion/types.js';
import { validateSpringForFrameLoop, type SpringParams } from '../spring.js';

/** Один период в миллисекундах, а не время полного затухания. */
export function responseSpring(response: number, bounce: number): SpringParams {
  const frequency = 2000 * Math.PI / response;
  return { mass: 1, stiffness: frequency * frequency, damping: 2 * (1 - bounce) * frequency };
}

/** Сохраняем физические параметры без копии; пересчёт нужен только при создании. */
export function resolveSpring(input: MotionSpring): SpringParams {
  let spring: SpringParams;
  if (input?.mass !== undefined) {
    if (input.response !== undefined || input.bounce !== undefined) throw new MotionParamError('LM088: use mass/stiffness/damping or response/bounce');
    spring = input;
  } else {
    if (!input || typeof input !== 'object' || input.damping !== undefined || input.stiffness !== undefined || 'duration' in input) throw new MotionParamError('LM088: use mass/stiffness/damping or response/bounce');
    const { response = 320, bounce = 0 } = input;
    if (!Number.isFinite(response) || response <= 0) throw new MotionParamError('LM108: response > 0 ms');
    if (!Number.isFinite(bounce) || bounce < 0 || bounce >= 1) throw new MotionParamError('LM109: 0 <= bounce < 1');
    spring = responseSpring(response, bounce);
  }
  validateSpringForFrameLoop(spring);
  return spring;
}
