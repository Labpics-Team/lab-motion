/**
 * native/spring-linear.ts — SSOT дефолт-пружины native: замкнутая форма →
 * длительность и CSS linear()-строка. Общий шов для runtime ./native и
 * build-time compiler-lowering (#208): компилятор потребляет ровно тот же
 * канонический артефакт, что уходит браузеру, поэтому обе стороны совпадают
 * бит-в-бит по построению. Любое изменение здесь меняет и runtime, и compiled
 * поведение сразу.
 */

import { BASE_GRID_MAX } from '../compositor/segmenter.js';

export interface NativeSpring {
  readonly mass: number;
  readonly stiffness: number;
  readonly damping: number;
}

type Curve = readonly [number, string];

// Одна последняя кривая. Ключ — коэффициенты нормализованного уравнения,
// поэтому изменение исходного объекта не оставляет устаревшую траекторию.
let lastFrequency: number;
let lastDecay: number;
let lastCurve: Curve;

export function springLinear({
  stiffness: k = 170, damping: c = 26, mass: m = 1,
}: Partial<NativeSpring> = {}): Curve {
  if (!(k > 0 && c > 0 && m > 0)
    || !Number.isFinite(k) || !Number.isFinite(c) || !Number.isFinite(m)) {
    throw RangeError('spring parameters must be finite and positive');
  }
  const w = Math.sqrt(k / m);
  // Сначала нормализуем ОДУ по mass: `2*m` само переполняется при конечных
  // scale-equivalent m/k/c и не должно менять физику той же системы.
  const a = c / m / 2;
  if (lastFrequency === w && lastDecay === a) return lastCurve;
  const d = Math.sqrt(Math.abs(w * w - a * a));
  // Number.EPSILON = 2^-52 в binary64, поэтому его положительный корень
  // представим точно как 2^-26 и не требует отдельного Math.sqrt на вызов.
  const critical = d <= w * 2 ** -26;
  const under = a < w && !critical;
  const fast = critical ? w : a + d;
  const slow = critical ? w : w * w / fast;
  const remaining = under
    ? (t: number) => Math.exp(-a * t)
      * (Math.cos(d * t) + a / d * Math.sin(d * t))
    : critical
      ? (t: number) => Math.exp(-w * t) * (1 + w * t)
      : (t: number) => (fast * Math.exp(-slow * t) - slow * Math.exp(-fast * t))
        / (fast - slow);

  // ε=1e-3 — тот же физический settle-допуск, что у runtime пакета. Для
  // осцилляций длительность выводится из строгих огибающих позиции и скорости;
  // монотонные режимы ищутся в безразмерном времени медленного полюса.
  const epsilon = 1e-3;
  let duration = under
    ? Math.log(Math.max(
        w / d / epsilon,
        w * w / d / (30 * epsilon),
      )) / a
    : 0;
  if (!under) {
    // В обоих монотонных режимах v = slow · (1 − x − exp(−fast · t)).
    // Считаем 1 − x напрямую, пока скорость ещё различима у самой цели.
    let distance;
    do {
      duration += 1 / (30 * slow);
      distance = remaining(duration);
    } while (distance > epsilon ||
      (distance - Math.exp(-fast * duration)) * slow / 30 > epsilon);
  }

  // Для линейной интерполяции ошибка сегмента <= max|x''|*h^2/8. У пассивной
  // step-response max|x''|=ω², поэтому число узлов выводится из ε, не из Hz/cap.
  const count = Math.ceil(duration * w / Math.sqrt(8 * epsilon));
  // Тот же физический потолок, что у полного compositor-компилятора: выше
  // синхронной CSS-строки живой solver дешевле и не блокирует event loop.
  if (!(count <= BASE_GRID_MAX)) throw RangeError('spring is not representable');
  const points = [0];
  for (let index = 1; index < count; index++) {
    points[index] = Math.round((1 - remaining(duration * index / count)) * 1e4) / 1e4;
  }
  lastFrequency = w;
  lastDecay = a;
  return lastCurve = [duration * 1000, `linear(${points},1)`];
}
