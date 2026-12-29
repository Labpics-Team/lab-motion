/**
 * Внутренний исполняемый план WAAPI без публичных raw diagnostics. Оба движка
 * делят serialized samples: Chromium — для snapshot строки, WebKit — ещё и как
 * явные keyframes.
 *
 * Публичный compileSpringPlan добавляет свежие nodes для инспекции. Движкам они
 * не нужны, поэтому этот внутренний путь не строит и не удерживает их на hit.
 */

import type { SpringParams } from '../spring.js';
import { finiteOr } from '../internal/finite.js';
import {
  clearSpringExecutionArtifactCacheUnchecked,
  compileSpringExecutionArtifactTupleUnchecked,
  DEFAULT_TOLERANCE,
  type SpringSerializedSamples,
} from './curve.js';
import { requiresExplicitSpringKeyframes } from './detect.js';

export interface SpringExecutionPlan {
  readonly keyframes: Record<string, string | number>[];
  readonly easing: string;
  readonly duration: number;
  readonly iterations: 1;
  readonly fill: 'none' | 'forwards' | 'backwards' | 'both';
  readonly composite: 'replace' | 'add' | 'accumulate';
  /** Защищённые serialized stops текущего execution-плана. */
  readonly samples?: SpringSerializedSamples | undefined;
}

/** Сброс ограниченного исполнительного кэша — только для прямых тестов. */
export function __resetSpringExecutionCache(): void {
  clearSpringExecutionArtifactCacheUnchecked();
}

type SpringFill = 'none' | 'forwards' | 'backwards' | 'both';
type SpringComposite = 'replace' | 'add' | 'accumulate';
type SpringFormat = ((v: number) => string | number) | undefined;

/** Бережём точные границы, включая -0 и встречные MAX_VALUE. */
export function springValue(progress: number, from: number, to: number): number {
  return progress === 0 ? from : progress === 1 ? to : finiteOr((1 - progress) * from + progress * to, to);
}

/** Промежуточные кадры нужны только WebKit. У других движков уже есть linear(). */
export function springKeyframes(
  property: string,
  from: number,
  to: number,
  format: SpringFormat,
  samples: SpringSerializedSamples,
  explicit: boolean,
): Record<string, string | number>[] {
  const count = explicit ? samples.length / 2 : 2;
  const frames = new Array<Record<string, string | number>>(count);
  const last = count - 1;
  for (let i = 0; i <= last; i++) {
    const index = i === last ? samples.length - 2 : i * 2;
    const value = springValue(samples[index + 1]!, from, to);
    frames[i] = {
      offset: samples[index]! / 100,
      [property]: format == null ? value : format(value),
    };
  }
  return frames;
}

export interface SpringExecutionOptions {
  readonly spring: SpringParams;
  readonly property: string;
  readonly from: number;
  readonly to: number;
  readonly v0?: number;
  readonly tolerance?: number;
  readonly fill?: 'none' | 'forwards' | 'backwards' | 'both';
  readonly composite?: 'replace' | 'add' | 'accumulate';
  readonly format?: (v: number) => string | number;
}

/** Диагностический снимок исполнения. Контроллер передаёт кадры в animate напрямую. */
export type SpringRuntimeExecutionTuple = [
  keyframes: Record<string, string | number>[],
  easing: string,
  duration: number,
  fill: SpringFill,
  composite: SpringComposite,
  samples: SpringSerializedSamples,
];

/** Собирает те же кадры, что и контроллер, из уже проверенных параметров. */
export function compileSpringRuntimeExecutionTupleUnchecked(
  spring: SpringParams,
  property: string,
  from: number,
  to: number,
  v0: number,
  tolerance: number,
  fill: SpringFill | undefined,
  composite: SpringComposite | undefined,
  format: SpringFormat,
): SpringRuntimeExecutionTuple {
  const artifact = compileSpringExecutionArtifactTupleUnchecked(
    spring,
    v0,
    tolerance,
  );
  const explicit = requiresExplicitSpringKeyframes();
  const samples = artifact[1];
  return [
    springKeyframes(property, from, to, format, samples, explicit),
    explicit ? 'linear' : artifact[0],
    artifact[2],
    fill ?? 'both',
    composite ?? 'replace',
    samples,
  ];
}

/**
 * Исполняемый путь выбирает форму плана по реальному движку:
 * Chromium/Firefox сохраняют двухточечный CSS linear() и ранний строковый
 * попадание в bounded cache; WebKit получает адаптивные явные кадры с обычным `linear`,
 * который продолжает исполняться при блокировке главного потока.
 */
export function compileSpringRuntimeExecutionPlanUnchecked(
  options: SpringExecutionOptions,
): SpringExecutionPlan & { readonly samples: SpringSerializedSamples } {
  const tuple = compileSpringRuntimeExecutionTupleUnchecked(
    options.spring,
    options.property,
    options.from,
    options.to,
    options.v0 ?? 0,
    options.tolerance ?? DEFAULT_TOLERANCE,
    options.fill,
    options.composite,
    options.format,
  );
  return {
    keyframes: tuple[0],
    easing: tuple[1],
    duration: tuple[2],
    iterations: 1,
    fill: tuple[3],
    composite: tuple[4],
    samples: tuple[5],
  };
}
