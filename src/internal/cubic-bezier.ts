/** Невалидирующее ядро CSS cubic-bezier для публичного easing и defaults. */
import { clampFinite } from './finite.js';

/** Предусловие: конечные координаты, x1 и x2 в [0,1]. */
export function cubicBezierUnchecked(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): (t: number) => number {
  const a = 1 + 3 * (x1 - x2), b = 3 * (x2 - 2 * x1), c = 3 * x1;
  return (x: number): number => {
    if (!(x > 0)) return 0;
    if (x >= 1) return 1;
    // x(t) монотонна, но производная может быть нулевой даже внутри.
    // Шаг Ньютона за пределами оставшейся дуги заменяем её серединой.
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 55; i++) {
      const error = ((a * t + b) * t + c) * t - x;
      if (!error) break;
      if (error > 0) hi = t; else lo = t;
      const next = t - error / ((3 * a * t + 2 * b) * t + c);
      if (Math.abs(t - next) < Number.EPSILON) break;
      t = next > lo && next < hi ? next : (lo + hi) / 2;
    }
    return clampFinite(3 * t * (1 - t) * ((1 - t) * y1 + t * y2) + t * t * t);
  };
}
