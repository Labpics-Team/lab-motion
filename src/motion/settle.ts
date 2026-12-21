// Время измеряем в 1/ω. Через 10 таких интервалов ошибка позиции меньше 0.001.
export const RATE = 18;
export const SETTLE_MS: number = 10_000 / RATE;

/** Общая сетка в безразмерном времени, с точными значениями на обоих краях. */
export function curve(from: number, to: number, lead = 0): string {
  const points = [from];
  for (let i = 1; i < 256; i++) {
    const t = i * 10 / 256;
    const value = to + ((from - to) * (1 + t) + lead * t) * Math.exp(-t);
    points.push(Math.round(value * 1e5) / 1e5);
  }
  points.push(to);
  return `linear(${points})`;
}

/**
 * Закрытая форма критической пружины, сразу в координатах двух поз.
 * Положение — выпуклая комбинация from, from + v/ω и to с весами
 * e^-t, t·e^-t и 1 − (1+t)·e^-t. Даже резкий бросок остаётся внутри [0,1].
 */
export function settle(from: number, to: number, velocity: number): { easing: string; speed(ms: number): number } {
  const lead = Math.min(1 - from, Math.max(-from, velocity / RATE));
  return {
    easing: curve(from, to, lead),
    speed(ms) {
      const t = ms * RATE / 1000;
      return t >= 10 ? 0 : RATE * (lead - (from - to + lead) * t) * Math.exp(-t);
    },
  };
}
