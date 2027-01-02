/** Регулярная десятичная сетка. Возле половинного шага округляем исходную дробь, до потери точности умножения. */
export function roundStop(value: number, digits: number): number {
  const scale = 10 ** digits;
  const n = value * scale;
  if (digits <= 15 && Math.abs(n) < 2 ** 52 && Math.abs(n % 1) !== .5) return Math.round(n) / scale + 0;
  return digits > 100 ? value : +value.toFixed(digits) + 0;
}
