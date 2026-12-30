/**
 * src/future-layout/transaction.ts — one-shot transaction сопряжённой
 * поверхности: lifecycle, cancel, tier и постоянное число effects.
 *
 * Порядок (спека «COMMIT TRANSACTION»):
 *   capture old → commit final state → commit barrier → verify target →
 *   capture new → build snapshot tree → ready → start effects → active
 *   phase → release snapshots.
 * Commit конечного DOM НЕ откатывается при cancel(): cancel немедленно
 * раскрывает уже committed DOM (skipTransition снимает snapshot-плоскости).
 *
 * Representation (эмпирически сертифицирована в browser): сопряжённая
 * геометрия G·F_j·R_j=1 живёт в pseudo-tree same-document View Transition —
 * 5 генерируемых CSS-анимаций (group scale, old scale+opacity, new
 * scale+opacity) на ::view-transition-group/old/new. WAAPI-pseudoElement в
 * Chromium не исполняется (animation создаётся, но не влияет на рендер и не
 * продлевает transition), поэтому нативный tier — только generated CSS
 * (compositor-driven transform/opacity, off-main). Pseudo-модель
 * сертифицируется экспериментом: group-бокс обязан равняться committed ширине
 * (host-fit B=W1); иначе — snap без Infinity/NaN в CSS.
 *
 * Tier выбирается capability-экспериментом, не предположением:
 *   VT доступен + модель псевдодерева доказана + артефакт доказуем →
 *   native (постоянное число CSS-effects = 5); иначе snap (мгновенное
 *   раскрытие committed DOM).
 *
 * Terminal authority: vt.finished (transition завершается, когда все
 * CSS-анимации псевдодерева закончились). Без observer в active phase не
 * планируется ни одного rAF (спека «OBSERVER CLOCK»).
 */

import type { SpringParams } from '../spring.js';
import { compileValidatedSurface, type SurfaceExecutionArtifact } from './artifact.js';
import type { SurfaceGeneration } from './coordinator.js';
import { createSurfaceObserver, type SurfaceFrameView, type SurfaceObserverClock } from './observer.js';

export type SurfaceState =
  | 'capturing-old'
  | 'committing'
  | 'capturing-new'
  | 'running'
  | 'released'
  | 'canceled'
  | 'failed';

export type SurfaceTier =
  | 'future-layout-native'
  | 'future-layout-snap'
  | 'future-layout-projection';

/** Первый значимый input intent: finish раскрывает committed DOM завершением,
 * cancel — отменой; block игнорирует input до терминального состояния. */
export type SurfaceInputPolicy = 'finish' | 'cancel' | 'block';

/** V1: preserve-start для bounded list viewport; none — без коррекции. */
export type SurfaceScrollAnchor = 'preserve-start' | 'none';

export interface SurfaceTargetLike {
  readonly style: {
    setProperty(name: string, value: string): void;
    getPropertyValue(name: string): string;
    removeProperty?(name: string): string;
  };
  getBoundingClientRect?(): { width: number };
  animate?(keyframes: unknown, timing: unknown): { cancel(): void };
}

export interface SurfaceControls {
  readonly committed: Promise<void>;
  readonly ready: Promise<void>;
  readonly finished: Promise<void>;
  cancel(): void;
  readonly state: SurfaceState;
  readonly tier: SurfaceTier;
}

export interface SurfaceRunOptions {
  readonly spring: SpringParams;
  readonly onFrame?: ((frame: SurfaceFrameView) => void) | undefined;
  /** Явное значение; иначе среда читается вызывающим фасадом. */
  readonly reducedMotion?: boolean | undefined;
  /** Начальная скорость прогресса (поддерживается позитивным сертификатом). */
  readonly initialVelocity?: number | undefined;
  /** Default 'finish': первый input intent раскрывает committed DOM. */
  readonly inputPolicy?: SurfaceInputPolicy | undefined;
  /** Default 'preserve-start': коррекция scroll внутри commit barrier. */
  readonly scrollAnchor?: SurfaceScrollAnchor | undefined;
  /** FutureLayoutTransaction.commit: конечное изменение state/DOM.
   * По умолчанию — единственный inline-width commit. */
  readonly commit?: (() => void | Promise<void>) | undefined;
}

/** Same-document View Transition: структурный контракт (thenable-совместимый
 * ready/finished, skipTransition). Capability определяется экспериментом. */
export interface SurfaceViewTransitionLike {
  readonly ready?: Promise<void> | undefined;
  readonly finished?: Promise<void> | undefined;
  skipTransition?(): void;
}

/** Same-document View Transition host: capability определяется экспериментом
 * (startViewTransition может отсутствовать), CSS-инжект обязателен всегда.
 * injectCss аддитивен: повторный вызов дополняет тот же временный stylesheet. */
export interface SurfaceHostLike {
  injectCss?(css: string): void;
  removeCss?(): void;
  startViewTransition?(update: () => void | Promise<void>): unknown;
}

/** Сертифицированная pseudo-модель host: ширина group-бокса (база B) и
 * placement-transform group, который обязан сохраниться в keyframes. */
export interface SurfacePseudoModel {
  readonly groupWidth: number;
  readonly placement: string;
}

export interface SurfaceSeams extends SurfaceObserverClock {
  /** Барьер commit: по умолчанию один доставленный кадр. */
  readonly commitBarrier?: (() => Promise<void>) | undefined;
  /** Scroll anchor: чтение позиции ДО commit. */
  readonly getScroll?: (() => number) | undefined;
  /** Scroll anchor: запись позиции внутри commit barrier. */
  readonly scrollTo?: ((position: number) => void) | undefined;
  /** Input policy: подписка на первый значимый intent; возврат — cleanup. */
  readonly onInputIntent?: ((handler: () => void) => () => void) | undefined;
  /** Document-scoped coordinator generation (terminal authority). */
  readonly generation?: SurfaceGeneration | undefined;
  /** VT host: generated CSS входит в consumer total; cleanup на terminal. */
  readonly host?: SurfaceHostLike | undefined;
  /** Capability/model эксперимент: сертифицированная pseudo-модель
   * (читается после VT-ready); undefined — модель недоказуема → snap. */
  readonly readPseudoModel?: ((name: string) => SurfacePseudoModel | undefined) | undefined;
}

/** Допуск сертификации базы B: group-бокс равен committed ширине. */
const MODEL_CERT_TOLERANCE_PX = 0.5;

/** 5 генерируемых CSS-анимаций псевдодерева (постоянное число effects):
 * group — внешний scale G(t)=W(t)/B; old/new — counter-scale R_j и opacity
 * crossfade. transform-origin: left top: граница растёт от левого края,
 * placement group сохранён в keyframes (UA ставит group через transform). */
function effectsCss(
  name: string,
  artifact: SurfaceExecutionArtifact,
  placement: string,
): string {
  const w0 = artifact.fromWidth;
  const w1 = artifact.toWidth;
  const dur = `${artifact.durationMs}ms`;
  const s0 = w0 / w1;
  const s1 = w1 / w0;
  return (
    `@keyframes ${name}-g { from { transform: ${placement} scaleX(${s0}); } to { transform: ${placement} scaleX(1); } }\n`
    + `@keyframes ${name}-os { from { transform: scaleX(1); } to { transform: scaleX(${s0}); } }\n`
    + `@keyframes ${name}-oo { from { opacity: 1; } to { opacity: 0; } }\n`
    + `@keyframes ${name}-ns { from { transform: scaleX(${s1}); } to { transform: scaleX(1); } }\n`
    + `@keyframes ${name}-no { from { opacity: 0; } to { opacity: 1; } }\n`
    + `::view-transition-group(${name}) { transform-origin: left top; animation: ${name}-g ${dur} ${artifact.easing} both; }\n`
    + `::view-transition-image-pair(${name}) { overflow: hidden; }\n`
    + `::view-transition-old(${name}) { transform-origin: left top; animation: ${name}-os ${dur} ${artifact.reciprocalEasing} both, ${name}-oo ${dur} ${artifact.blendEasing} both; }\n`
    + `::view-transition-new(${name}) { transform-origin: left top; animation: ${name}-ns ${dur} ${artifact.reciprocalEasing} both, ${name}-no ${dur} ${artifact.blendEasing} both; }`
  );
}

export function startSurfaceTransition(
  target: SurfaceTargetLike,
  fromWidth: number,
  toWidth: number,
  options: SurfaceRunOptions,
  seams: SurfaceSeams,
): SurfaceControls {
  let state: SurfaceState = 'capturing-old';
  let tier: SurfaceTier = 'future-layout-snap';
  let ended = false;
  let cssInjected = false;
  let vt: SurfaceViewTransitionLike | undefined;

  let commitDone!: () => void;
  let readyDone!: () => void;
  let finishDone!: () => void;
  const committed = new Promise<void>((resolve) => { commitDone = resolve; });
  const ready = new Promise<void>((resolve) => { readyDone = resolve; });
  const finished = new Promise<void>((resolve) => { finishDone = resolve; });
  let observer: ReturnType<typeof createSurfaceObserver> | undefined;
  let inputCleanup: (() => void) | undefined;
  const { generation, host, commitBarrier, readPseudoModel } = seams;
  const vtName = generation?.viewTransitionName ?? 'lm-surface';

  const finalize = (terminal: SurfaceState): void => {
    if (ended) return;
    ended = true;
    state = terminal;
    observer?.stop();
    inputCleanup?.();
    inputCleanup = undefined;
    // Terminal cleanup: временный stylesheet снимается ровно один раз
    // (спека «VIEW TRANSITION HOST»); skipTransition немедленно раскрывает
    // committed DOM, снимая snapshot-плоскости (cancel/supersede/finish).
    // Host-facing шаги изолированы: оторванный style element (re-render
    // фреймворка) не должен срывать generation release и резолвы обещаний.
    if (cssInjected) {
      try { host?.removeCss?.(); } catch { /* host уже отсоединён */ }
    }
    try { vt?.skipTransition?.(); } catch { /* transition уже завершён */ }
    vt = undefined;
    // Имя снимается только если цель всё ещё носит НАШЕ имя: при supersede
    // на той же цели новая generation уже назначила собственное имя.
    if (target.style.getPropertyValue('view-transition-name') === generation?.viewTransitionName) {
      try { target.style.removeProperty?.('view-transition-name'); } catch { /* цель уничтожена */ }
    }
    // Terminal authority coordinator'а: опубликованная generation — finish,
    // неопубликованная (snap/skip) — skip; cleanup ровно один раз.
    if (generation?.published) generation.finish();
    else generation?.skip();
    // Терминальный путь не оставляет висящих awaiter'ов: на happy path оба
    // уже зарезолвлены, на failed/canceled это no-op-страховка контракта.
    readyDone();
    commitDone();
    finishDone();
  };

  const release = (): void => finalize('released');

  const captureWidth = (): void => { target.getBoundingClientRect?.(); };

  // capture old ДО commit: animate() не обещает синхронный конечный DOM.
  captureWidth();
  // Scroll anchor: позиция фиксируется ДО commit, корректируется в barrier.
  const scroll0 = options.scrollAnchor === 'none' ? undefined : seams.getScroll?.();

  // Единственный commit конечного layout (либо FutureLayoutTransaction).
  // Canceled-гард: cancel ДО исполнения update callback не коммитит DOM.
  const applyCommit = (): void | Promise<void> => {
    if (ended) return;
    const result = options.commit !== undefined
      ? options.commit()
      : target.style.setProperty('width', `${toWidth}px`);
    // Публикация состояния — только после фактического применения commit.
    generation?.commit();
    return result;
  };

  // Commit уходит в microtask: старый визуальный state захвачен до него, а
  // барьер продолжается ДО резолва committed, чтобы наблюдатель committed
  // видел уже начавшийся capture-new/running, а не застрявший committing.
  void Promise.resolve().then(async () => {
    if (ended) return;
    state = 'committing';
    // UA-анимации псевдодерева отключаются ДО startViewTransition: браузер
    // не успевает запустить собственный transition поверх Lab Motion.
    if (generation && host?.injectCss) {
      host.injectCss(generation.generatedCss);
      cssInjected = true;
    }
    try {
      const started = host?.startViewTransition?.(applyCommit);
      if (started && typeof started === 'object') vt = started as SurfaceViewTransitionLike;
    } catch { /* нет VT — коммитим напрямую */ }
    // Skip может отклонить finished до готовности снимков.
    const completion = vt?.finished;
    const terminal = typeof completion?.then === 'function' ? Promise.resolve(completion).catch(() => {}) : undefined;
    await (vt ? vt.ready : applyCommit());
    if (ended || generation?.superseded) return release();
    await commitBarrier?.();
    if (ended || generation?.superseded) return release();
    if (scroll0 !== undefined) seams.scrollTo?.(scroll0);
    state = 'capturing-new';
    captureWidth();

    // Без снимков нет движения: не компилируем ни пружину, ни обратную кривую.
    if (options.reducedMotion || !vt || !readPseudoModel) return release();
    const artifact = compileValidatedSurface(options.spring, fromWidth, toWidth, options.initialVelocity);
    if (!artifact) return release();
    const model = readPseudoModel(vtName);
    if (!model || !Number.isFinite(model.groupWidth)
      || Math.abs(model.groupWidth - toWidth) > MODEL_CERT_TOLERANCE_PX) return release();

    tier = 'future-layout-native';
    host?.injectCss?.(effectsCss(vtName, artifact, model.placement));
    if (ended || generation?.superseded) return release();
    generation?.onSupersede(release);
    state = 'running';
    readyDone();
    commitDone();

    const policy = options.inputPolicy;
    if (policy !== 'block') inputCleanup = seams.onInputIntent?.(policy === 'cancel' ? cancel : release);
    if (options.onFrame) {
      observer = createSurfaceObserver(artifact, options.onFrame);
      observer.start(seams);
    }

    // Без observer ни одного rAF: ждём конца CSS-анимаций в псевдодереве.
    if (terminal) void terminal.then(release);
    else setTimeout(release, artifact.durationMs + 250);
  }).catch(() => {
    // Host-сбой (update callback бросил, barrier упал): commit может быть не
    // применён — применяем его напрямую, чтобы final DOM был определён, и
    // терминализируем как failed без partial owner.
    try {
      if (target.style.getPropertyValue('width') !== `${toWidth}px` && !ended) {
        if (options.commit === undefined) target.style.setProperty('width', `${toWidth}px`);
      }
    } catch { /* цель уничтожена: final DOM недоопределим, фиксируем failed */ }
    finalize('failed');
  });

  const cancel = (): void => finalize('canceled');

  return {
    committed,
    ready,
    finished,
    cancel,
    get state(): SurfaceState {
      return state;
    },
    get tier(): SurfaceTier {
      return tier;
    },
  };
}
