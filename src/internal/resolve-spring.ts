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
export function springSettings(input: MotionSpring): [physics: SpringParams, clampByDefault: boolean] {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    if ('mass' in input) {
      if (!('response' in input || 'bounce' in input || 'duration' in input)) return [input as SpringParams, true];
    } else {
      for (const key in input) {
        if (!/^(response|bounce|clamp)$/.test(key)) throw new MotionParamError('LM088: mass/stiffness/damping or response/bounce');
      }
      const { response = 320, bounce = 0 } = input;
      if (!Number.isFinite(response) || response <= 0) throw new MotionParamError('LM108: response > 0 ms');
      if (!Number.isFinite(bounce) || bounce < 0 || bounce >= 1) throw new MotionParamError('LM109: bounce in [0,1)');
      return [responseSpring(response, bounce), !bounce];
    }
  }
  throw new MotionParamError('LM088: mass/stiffness/damping or response/bounce');
}

export function resolveSpring(input: MotionSpring): SpringParams {
  const spring = springSettings(input)[0];
  validateSpringForFrameLoop(spring);
  return spring;
}
