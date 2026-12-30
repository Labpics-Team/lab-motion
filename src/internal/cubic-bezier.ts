/** Невалидирующее ядро CSS cubic-bezier для публичного easing и defaults. */

import { clampFinite as finite } from './finite.js';

const NEWTON_ITERS = 8;
const EPSILON = 1e-7;
const DERIV_THRESHOLD = 1e-6;
const TABLE_SIZE = 11;

function xAt(t: number, x1: number, x2: number): number {
  return (1 - t) * 3 * (1 - t) * t * x1
    + 3 * (1 - t) * t * t * x2
    + t * t * t;
}

function dxAt(t: number, x1: number, x2: number): number {
  return 3 * (1 - t) * (1 - t) * x1
    + 6 * (1 - t) * t * (x2 - x1)
    + 3 * t * t * (1 - x2);
}

/** Предусловие: finite control points, x1/x2 в [0,1], не diagonal fast-path. */
export function cubicBezierUnchecked(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): (t: number) => number {
  const table = new Float64Array(TABLE_SIZE);
  for (let i = 0; i < TABLE_SIZE; i++) table[i] = xAt(i / (TABLE_SIZE - 1), x1, x2);

  return (input: number): number => {
    if (!Number.isFinite(input)) return Number.isNaN(input) || input < 0 ? 0 : 1;
    if (input <= 0) return 0;
    if (input >= 1) return 1;
    let intervalStart = 0;
    let sample = 1;
    const last = TABLE_SIZE - 1;
    while (sample !== last && table[sample]! <= input) {
      intervalStart += 1 / last;
      sample++;
    }
    sample--;
    const distance = (input - table[sample]!) / (table[sample + 1]! - table[sample]!);
    let guess = intervalStart + distance / last;
    let slope = dxAt(guess, x1, x2);
    if (slope >= DERIV_THRESHOLD) {
      for (let i = 0; i < NEWTON_ITERS; i++) {
        if (slope === 0) break;
        const next = guess - (xAt(guess, x1, x2) - input) / slope;
        // В неподвижной точке оставшиеся шаги дают те же binary64-биты.
        if (next === guess) break;
        guess = next;
        slope = dxAt(guess, x1, x2);
      }
    } else {
      let lo = intervalStart;
      let hi = intervalStart + 1 / last;
      guess = (lo + hi) / 2;
      for (let i = 0; i < 54; i++) {
        const delta = xAt(guess, x1, x2) - input;
        if (Math.abs(delta) < EPSILON) break;
        if (delta < 0) lo = guess;
        else hi = guess;
        guess = (lo + hi) / 2;
      }
    }
    return finite(xAt(guess, y1, y2));
  };
}
