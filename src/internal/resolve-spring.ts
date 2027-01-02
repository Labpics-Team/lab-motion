import { MotionParamError } from '../errors.js';
import type { MotionSpring } from './types.js';
import { validateSpringForFrameLoop, type SpringParams } from '../spring.js';

/** Общая физика для периода в секундах, отклика в мс и других параметризаций. */
export function springParams(omega: number, ratio: number, mass: number): SpringParams {
  return { mass, stiffness: mass * omega * omega, damping: 2 * mass * ratio * omega };
}

export function responseSpring(response: number, bounce: number): SpringParams {
  return springParams(2000 * Math.PI / response, 1 - bounce, 1);
}

/** Физические параметры остаются живыми. Короткая запись пересчитывается один раз. */
export function toPhysics(input: MotionSpring): SpringParams {
  // Физические параметры могут нести данные приложения. Не читаем лишние поля.
  const physical = input?.mass !== undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input) || (physical
    ? 'response' in input || 'bounce' in input || 'duration' in input
    : Object.keys(input).some(key => !/^(response|bounce|clamp)$/.test(key)))) {
    throw new MotionParamError('LM088: mass/stiffness/damping or response/bounce');
  }
  let spring: SpringParams;
  if (physical) spring = input;
  else {
    const { response = 320, bounce = 0 } = input;
    if (!Number.isFinite(response) || response <= 0) throw new MotionParamError('LM108: response > 0 ms');
    if (!Number.isFinite(bounce) || bounce < 0 || bounce >= 1) throw new MotionParamError('LM109: bounce in [0,1)');
    spring = responseSpring(response, bounce);
  }
  return spring;
}

export function resolveSpring(input: MotionSpring): SpringParams {
  const spring = toPhysics(input);
  validateSpringForFrameLoop(spring);
  return spring;
}
