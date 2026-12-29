import type { RequestFrameFn } from '../motion-value.js';
import { FIXED_DT_S } from './constants.js';

export function frameTime(): number | undefined {
  return globalThis.performance?.now();
}

export const defaultRequestFrame: RequestFrameFn = /* @__PURE__ */ Object.assign(
  (cb: (ts?: number) => void): number => {
    if (typeof requestAnimationFrame !== 'undefined') return requestAnimationFrame(cb);
    return setTimeout(cb, FIXED_DT_S * 1000) as unknown as number;
  },
  { now: frameTime },
);
