import { MotionParamError } from '../errors.js';
import { CONVERGENCE_THRESHOLD } from '../internal/constants.js';
import { solveSpring } from '../internal/solver.js';
import {
  settleTimeUpperBound,
  type SpringParams,
} from '../spring.js';

/** Один узел linear(): нормализованный прогресс + доля времени в процентах. */
export interface SpringNode {
  /** Значение прогресса p(τ) ∈ ℝ (может >1/<0 при перелёте underdamped). */
  readonly progress: number;
  /** Доля времени τ·100 ∈ [0, 100] — input-процент стопа CSS linear(). */
  readonly percent: number;
}

// N ограничивает стоимость и задаёт первую касательную. Для τ=t/T
// берём ту же границу ускорения, что и при выборе шага, в точке τ=0.
// При N ≥ √(M/(2ε)) шаг 1/N даёт ошибку хорды ≤ ε/4.
const BASE_GRID_FLOOR = 24;
const BASE_GRID_MIN = 32;
export const BASE_GRID_MAX = 4096;

// Один и тот же горизонт нужен и для оценки длительности, и для исполнения.

function springCompileHorizon(
  params: SpringParams,
  v0: number,
  tolerance: number,
): number {
  return extendHorizon(params, tolerance, settleTimeUpperBound(params, v0));
}

/** Добавка на хвост с учётом точности CSS. */
export function extendHorizon(params: SpringParams, tolerance: number, settle: number): number {
  const omega2 = params.stiffness / params.mass;
  const alpha = params.damping / params.mass / 2;
  const delta = omega2 - alpha * alpha;
  const rate = delta >= 0 ? alpha : omega2 / (alpha + Math.sqrt(-delta));
  return settle + Math.max(0, Math.log(CONVERGENCE_THRESHOLD * 16 / tolerance)) / rate;
}

function requiredGridSize(
  params: SpringParams,
  settle: number,
  tolerance: number,
  v0: number,
): number {
  const w = Math.sqrt(params.stiffness / params.mass) * settle;
  const v = v0 * settle;
  const curvature = Math.hypot(w * v, w * w - params.damping / params.mass * settle * v);
  const raw = Math.sqrt(curvature / (2 * tolerance));
  // Целое ≥ BASE_GRID_MIN, NaN или Infinity: сравнение с пределом отсекает оба сбоя.
  return Math.max(BASE_GRID_MIN, Math.ceil(raw) + BASE_GRID_FLOOR);
}

/** Консервативное число интервалов до учёта затухания. */
export function baseGridSize(
  params: SpringParams,
  settle: number,
  tolerance: number,
  v0 = 0,
): number {
  const required = requiredGridSize(params, settle, tolerance, v0);
  if (!(required <= BASE_GRID_MAX)) {
    failSpringCurveBudget();
  }
  return required;
}

/** Проверяем стоимость до передачи движения новой цели. */
export function fitsSpringCurveBudget(
  params: SpringParams,
  v0: number,
  tolerance: number,
): boolean {
  const settle = springCompileHorizon(params, v0, tolerance);
  const required = requiredGridSize(params, settle, tolerance, v0);
  return required <= BASE_GRID_MAX;
}

/** Компилятор отказал до выборки узлов; пересчитывать бюджет для ошибки не нужно. */
export function failSpringCurveBudget(): never {
  throw new MotionParamError('LM016');
}

export function buildSpringNodes(
  params: SpringParams,
  v0: number,
  tolerance: number,
): SpringNode[] {
  return buildSpringNodesWithHorizon(params, v0, tolerance)[0];
}

export function buildSpringNodesWithHorizon(
  params: SpringParams,
  v0: number,
  tolerance: number,
): [nodes: SpringNode[], horizon: number] {
  const settle = springCompileHorizon(params, v0, tolerance);
  const packed = buildSpringNodesAtHorizon(params, v0, tolerance, settle,
    baseGridSize(params, settle, tolerance, v0));
  const nodes: SpringNode[] = [];
  for (let i = 0; i < packed.length; i += 2)
    nodes.push({ percent: packed[i]!, progress: packed[i + 1]! });
  return [nodes, settle];
}

/** При расчёте только длительности узлы не нужны. */
export function tryBuildSpringNodes(
  params: SpringParams, v0: number, tolerance: number,
): [nodes: Float64Array, horizon: number] | undefined;
export function tryBuildSpringNodes(
  params: SpringParams, v0: number, tolerance: number, terminal?: boolean,
): [nodes: Float64Array | undefined, horizon: number] | undefined;
export function tryBuildSpringNodes(
  params: SpringParams,
  v0: number,
  tolerance: number,
  terminal?: boolean,
): [nodes: Float64Array | undefined, horizon: number] | undefined {
  const settle = springCompileHorizon(params, v0, tolerance);
  const intervals = requiredGridSize(params, settle, tolerance, v0);
  if (!(intervals <= BASE_GRID_MAX)) return undefined;
  return [
    terminal ? undefined : buildSpringNodesAtHorizon(params, v0, tolerance, settle, intervals),
    settle,
  ];
}

/** Пружина из покоя использует тот же горизонт. */
export function buildRestingSpringNodesWithHorizon(
  params: SpringParams,
  tolerance: number,
): [nodes: Float64Array, horizon: number] {
  const settle = springCompileHorizon(params, 0, tolerance);
  return [
    buildSpringNodesAtHorizon(
      params,
      0,
      tolerance,
      settle,
      baseGridSize(params, settle, tolerance),
    ),
    settle,
  ];
}

// Работает как в секундах, так и на [0,1] при соответствующих w, c, v.
export function springStep(w: number, c: number, x: number, v: number, tolerance: number): number {
  const a = w * w * (1 - x) - c * v;
  const bound = Math.min(Math.hypot(w * v, a), Math.hypot(a, w * v + c / w * a));
  return 2 * Math.sqrt(tolerance / bound);
}

// Время нормировано на [0,1]. И скорость, и ускорение пружины решают
// z″ + c z′ + w² z = 0. Энергия (w z)² + (z′)² убывает со скоростью 2c(z′)².
// Подставляя z = x′ и z = x″, получаем две границы |x″| на всём остатке пути.
// На каждом шаге берём более точную. Ошибка хорды ≤ M·h²/8 даёт шаг
// h = 2√(ε/M). Половина допуска остаётся на концы и округление CSS.
function buildSpringNodesAtHorizon(
  params: SpringParams,
  v0: number,
  tolerance: number,
  T: number,
  intervals: number,
): Float64Array {
  const w = Math.sqrt(params.stiffness / params.mass) * T;
  const c = params.damping / params.mass * T;

  // Первая хорда передаёт исходную скорость даже при смене направления.
  // Повторяем перевод процентов в долю времени, который сделает браузер.
  const anchor = .5 / intervals * 100;
  const samples = [0, 0, anchor, v0 * (anchor / 100 * T)];
  const point = { value: 0, velocity: 0 };
  for (let t = 1 / intervals; t < 1;) {
    solveSpring(params, t * T, v0, point);
    samples.push(t * 100, point.value);
    const step = Math.max(1 / intervals, springStep(w, c, point.value, point.velocity * T, tolerance));
    if (step >= 1 - t) break;
    // Два последних отрезка поровну, чтобы CSS не склеил почти совпавшие точки.
    t += Math.min(step, (1 - t) / 2);
  }
  samples.push(100, 1);
  return new Float64Array(samples);
}
