/**
 * Внутренний компилятор spring → CSS linear().
 *
 * Generic-путь хранит artifact в exact-key LRU; узкий native v0=0
 * использует ограниченный список без веса generic Map в своём bundle-графе.
 * Оба пути вызывают один emitter: Chromium исполняет CSS linear()-строку,
 * WebKit строит кадры из тех же numeric stops. Абсолютное квантование ключа
 * запрещено: у малых валидных m/k/c оно меняло физику сильнее tolerance.
 */

import { MotionParamError } from '../errors.js';
import type { SpringParams } from '../spring.js';
import {
  DEFAULT_CACHE_CAPACITY,
  clearSpringLinearCache,
  createSpringLinearCacheState,
  lookupSpringLinearCache,
  storeSpringLinearCache,
  type SpringLinearCache,
} from './cache.js';
import { roundStop } from './format.js';
import {
  failSpringCurveBudget,
  buildRestingSpringNodesWithHorizon,
  tryBuildSpringNodes,
} from './segmenter.js';

export const DEFAULT_TOLERANCE: number = 1 / 400;

/** Чередование [percent, progress, ...]; percent — точное число CSS-токена в [0,100]. */
export type SpringSerializedSamples = Float64Array;

/** При перехвате читаем те же округлённые точки, которые получил браузер. */
export interface SpringExecutionArtifact {
  readonly easing: string;
  readonly samples: SpringSerializedSamples;
}

/** Объект с именованными полями нужен только при запросе самой кривой. */
export type SpringExecutionArtifactTuple = [
  easing: string,
  samples: SpringSerializedSamples,
  durationMs: number,
  facade?: SpringExecutionArtifact,
];

/**
 * Generic bounded cache на realm; default — build-константа, поэтому inline
 * складывает cold capacity-parser вне consumer-графа animate.
 */
const sharedCache = /* @__INLINE__ */ createSpringLinearCacheState<SpringExecutionArtifactTuple>(
  DEFAULT_CACHE_CAPACITY,
);

// Малая ёмкость — часть bundle/retention-контракта узкого native subpath;
// граница и FIFO-вытеснение защищены identity-тестом.
const RESTING_CACHE_CAPACITY = 8;

type RestingEntry = [
  mass: number,
  stiffness: number,
  damping: number,
  tolerance: number,
  artifact: SpringExecutionArtifactTuple,
];

// Native v0=0 не платит за generic hash-map/cache; линейный hit точен и ничего
// не аллоцирует.
const restingCache: RestingEntry[] = [];

export function validateTolerance(tolerance: number): number {
  if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance >= 1) {
    throw new MotionParamError('LM014');
  }
  return tolerance;
}

function emitArtifact(
  samples: SpringSerializedSamples,
  tolerance: number,
  durationMs: number,
  frequency: number,
  v0: number,
): SpringExecutionArtifactTuple {
  // Энергия убывает: даже максимальная скорость не превысит hypot(ω, v₀).
  // Поэтому не нужен проход по хордам перед сериализацией. Сетка 0.001%
  // мельче минимального интервала 50/4096%, концы и касательная точны.
  const precision = 8 / tolerance;
  const slope = Math.hypot(frequency, v0) * durationMs / 100000;
  const progressDigits = Math.max(4, Math.ceil(Math.log10(precision)));
  const percentDigits = Math.max(3, Math.ceil(Math.log10(precision * slope)));
  // Первую касательную передаём без округления.
  let out = `linear(0 0%, ${samples[3]} ${samples[2]}%`;
  for (let i = 4; i < samples.length - 2; i += 2) {
    const percent = samples[i] = roundStop(samples[i]!, percentDigits);
    const progress = samples[i + 1] = roundStop(samples[i + 1]!, progressDigits);
    out += `, ${progress} ${percent}%`;
  }
  return [out + ', 1 100%)', samples, durationMs];
}

/**
 * Валидированная кривая → единый execution artifact. На hit возвращается тот же
 * защищённый объект до построения sampling.
 */
export function compileSpringExecutionArtifactTupleUnchecked(
  spring: SpringParams,
  v0: number,
  tolerance: number,
  cache?: SpringLinearCache<SpringExecutionArtifactTuple>,
): SpringExecutionArtifactTuple {
  const artifact = tryCompileSpringExecutionArtifactTupleUnchecked(
    spring,
    v0,
    tolerance,
    cache,
  );
  return artifact ?? failSpringCurveBudget();
}

/** На промахе проверяем бюджет до выборки первого узла. */
export function tryCompileSpringExecutionArtifactTupleUnchecked(
  spring: SpringParams,
  v0: number,
  tolerance: number,
  cache: SpringLinearCache<SpringExecutionArtifactTuple> = sharedCache,
): SpringExecutionArtifactTuple | undefined {
  const { mass, stiffness, damping } = spring;
  const hit = /* @__INLINE__ */ lookupSpringLinearCache(cache, mass, stiffness, damping, v0, tolerance);
  if (hit) return hit;
  const build = tryBuildSpringNodes(spring, v0, tolerance);
  if (!build) return;
  const artifact = emitArtifact(build[0], tolerance, build[1] * 1000, Math.sqrt(stiffness / mass), v0);
  /* @__INLINE__ */ storeSpringLinearCache(cache, mass, stiffness, damping, v0, tolerance, artifact);
  return artifact;
}

/**
 * Совместимый named-seam для прямой диагностики. Facade создаётся максимум один
 * раз на cache entry; production-пути используют tuple и не платят аллокацией.
 */
export function compileSpringExecutionArtifactUnchecked(
  spring: SpringParams,
  v0: number,
  tolerance: number,
  cache?: SpringLinearCache<SpringExecutionArtifactTuple>,
): SpringExecutionArtifact {
  const artifact = compileSpringExecutionArtifactTupleUnchecked(
    spring,
    v0,
    tolerance,
    cache,
  );
  return artifact[3] ??= { easing: artifact[0], samples: artifact[1] };
}

/** v0=0 artifact без generic velocity-envelope в native-графе. */
export function compileRestingSpringExecutionArtifactTupleUnchecked(
  spring: SpringParams,
  tolerance: number,
): SpringExecutionArtifactTuple {
  const { mass, stiffness, damping } = spring;
  // Обратный поиск даёт горячим новым ключам короткий путь.
  for (let i = restingCache.length; i--;) {
    const entry = restingCache[i]!;
    if (
      entry[0] === mass
      && entry[1] === stiffness
      && entry[2] === damping
      && entry[3] === tolerance
    ) return entry[4];
  }
  const build = buildRestingSpringNodesWithHorizon(spring, tolerance);
  const artifact = emitArtifact(build[0], tolerance, build[1] * 1000, Math.sqrt(stiffness / mass), 0);
  restingCache.push([mass, stiffness, damping, tolerance, artifact]);
  if (restingCache.length > RESTING_CACHE_CAPACITY) restingCache.shift();
  return artifact;
}

/** Герметичный сброс всех execution artifact-кэшей. */
export function clearSpringExecutionArtifactCacheUnchecked(): void {
  clearSpringLinearCache(sharedCache);
  restingCache.length = 0;
}
