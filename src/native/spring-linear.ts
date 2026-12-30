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

const enum Tolerance { Position = 1e-3 }

// Одна последняя кривая. Ключ — коэффициенты нормализованного уравнения,
// поэтому изменение исходного объекта не оставляет устаревшую траекторию.
let lastFrequency: number;
let lastDecay: number;
let lastCurve: Curve;

export function springLinear({
  stiffness: k = 170, damping: c = 26, mass: m = 1,
}: Partial<NativeSpring> = {}): Curve {
  if (![k, c, m].every(n => n > 0 && Number.isFinite(n))) {
    throw RangeError('spring: finite numbers > 0');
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

  // ε=1e-3 — тот же физический settle-допуск, что у runtime пакета. Для
  // осцилляций длительность выводится из строгих огибающих позиции и скорости;
  // монотонные режимы ищутся в безразмерном времени медленного полюса.
  let duration = 0;
  let remaining: (t: number) => number;
  if (under) {
    duration = Math.log(Math.max(w / d / Tolerance.Position, w * w / d / (30 * Tolerance.Position))) / a;
    remaining = t => Math.exp(-a * t) * (Math.cos(d * t) + a / d * Math.sin(d * t));
  } else {
    const fast = critical ? w : a + d;
    const slow = critical ? w : w * w / fast;
    remaining = critical
      ? t => Math.exp(-w * t) * (1 + w * t)
      : t => (fast * Math.exp(-slow * t) - slow * Math.exp(-fast * t)) / (fast - slow);
    // В обоих монотонных режимах v = slow · (1 − x − exp(−fast · t)).
    // Считаем 1 − x напрямую, пока скорость ещё различима у самой цели.
    let distance;
    do {
      distance = remaining(duration += 1 / (30 * slow));
    } while (distance > Tolerance.Position ||
      (distance - Math.exp(-fast * duration)) * slow / 30 > Tolerance.Position);
  }

  // Для линейной интерполяции ошибка сегмента <= max|x''|*h^2/8. У пассивной
  // step-response max|x''|=ω², поэтому число узлов выводится из ε, не из Hz/cap.
  const count = Math.ceil(duration * w / Math.sqrt(8 * Tolerance.Position));
  // Тот же физический потолок, что у полного compositor-компилятора: выше
  // синхронной CSS-строки живой solver дешевле и не блокирует event loop.
  if (!(count <= BASE_GRID_MAX)) throw RangeError('spring is not representable');
  let points = 'linear(0';
  for (let index = 1; index < count; index++) {
    points += ',' + Math.round((1 - remaining(duration * index / count)) * 1e4) / 1e4;
  }
  lastFrequency = w;
  lastDecay = a;
  return lastCurve = [duration * 1000, points + ',1)'];
}
