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
    if (input.response !== undefined || input.bounce !== undefined) throw new MotionParamError('LM088');
    spring = input;
  } else {
    if (!input || input.damping !== undefined || input.stiffness !== undefined) throw new MotionParamError('LM088');
    const { response = 320, bounce = 0 } = input;
    if (!Number.isFinite(response) || response <= 0) throw new MotionParamError('LM108');
    if (!Number.isFinite(bounce) || bounce < 0 || bounce >= 1) throw new MotionParamError('LM109');
    spring = responseSpring(response, bounce);
  }
  validateSpringForFrameLoop(spring);
  return spring;
}
