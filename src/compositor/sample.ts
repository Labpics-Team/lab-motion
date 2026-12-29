/** Точный sampler фактически исполняемых serialized stops. */

import { finiteOr, finiteOrZero } from '../internal/finite.js';
import type { SpringSerializedSamples } from './curve.js';

export interface SerializedSpringSample {
  /** Нормализованный progress. */
  value: number;
  /** Производная progress/second. */
  velocity: number;
}

export interface AnimationTimeSource {
  readonly currentTime?: number | null;
}

/**
 * Реальный `null` означает unresolved/pending local time: effect ещё не имеет
 * видимого времени и должен читаться как pre-start, а не догонять JS clock.
 * Duck-объект без свойства сохраняет детерминированный fallback старых seams.
 * Числовые callers сохраняют -1 для pre-start; nullable reader нужен для
 * отличия actual null от известного отрицательного numeric local time.
 */
/** Числовая pre-start совместимость прежних sampler callers. */
export function animationTimeOrFallback(
  animation: AnimationTimeSource | undefined,
  fallbackMs: number,
): number {
  return animationLocalTimeOrFallback(animation, fallbackMs) ?? -1;
}

/** Настоящий null остаётся отличимым от любого конечного numeric local time. */
export function animationLocalTimeOrFallback(
  animation: AnimationTimeSource | undefined,
  fallbackMs: number,
): number | null {
  try {
    const current = animation?.currentTime;
    if (current === null || Number.isFinite(current)) return current as number | null;
  } catch {
    // Отказ host-getter не блокирует monotonic fallback clock.
  }
  return fallbackMs;
}

/**
 * Сэмплирует piecewise-linear easing за O(log K). На interior-kink производная
 * математически неоднозначна; upper-bound поиск выбирает правый сегмент, чтобы
 * новый tangent-anchor продолжил именно видимое движение после события.
 */
export function sampleSerializedSpring(
  samples: SpringSerializedSamples,
  durationMs: number,
  currentTimeMs: number,
  delayMs = 0,
  out?: SerializedSpringSample,
): SerializedSpringSample {
  return sampleSerializedSpringIntoUnchecked(
    samples,
    durationMs,
    currentTimeMs,
    delayMs,
    out ?? { value: 0, velocity: 0 },
  );
}

/** Allocation-free seam после проверки единоличного scratch-owner. */
export function sampleSerializedSpringIntoUnchecked(
  samples: SpringSerializedSamples,
  durationMs: number,
  currentTimeMs: number,
  delayMs: number,
  result: SerializedSpringSample,
): SerializedSpringSample {
  const activeMs = currentTimeMs - delayMs;
  if (activeMs < 0 || activeMs >= durationMs) {
    result.value = activeMs < 0 ? 0 : 1;
    result.velocity = 0;
    return result;
  }

  const percent = activeMs / durationMs * 100;
  const count = samples.length / 2;
  let lo = 1;
  let hi = count - 1;
  // upper_bound(percent): равный stop остаётся слева, поэтому slope берётся
  // справа. Stops строго возрастают по контракту сериализатора.
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid * 2]! <= percent) lo = mid + 1;
    else hi = mid;
  }
  const right = lo * 2;
  const x0 = samples[right - 2]!;
  const p0 = samples[right - 1]!;
  const gap = samples[right]! - x0;
  const p1 = samples[right + 1]!;
  const q = (percent - x0) / gap;
  const value = (1 - q) * p0 + q * p1;
  const velocity = (p1 - p0) / (gap * durationMs / 100_000);
  result.value = finiteOr(value, p1);
  result.velocity = finiteOrZero(velocity);
  return result;
}

/**
 * Денормализует slope progress/s в units/s без ложной потери adjacent-huge
 * диапазона. Конечную разность умножаем напрямую; split-products нужны только
 * когда сама разность переполнилась на MAX↔-MAX.
 */
export function scaleSerializedVelocity(
  progressVelocity: number,
  from: number,
  to: number,
): number {
  const range = to - from;
  const raw = Number.isFinite(range)
    ? progressVelocity * range
    : progressVelocity * to - progressVelocity * from;
  return finiteOrZero(raw);
}
