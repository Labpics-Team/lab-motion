/**
 * src/future-layout/route.ts — консервативный маршрутизатор
 * animate(..., { layout: 'project' }) в surface-транзакцию.
 *
 * Режим всегда явный: без layout:'project' прямой width-tween остаётся
 * прежним (спека «FALLBACK-МАТРИЦА»). Любое сомнение (не width-пара,
 * неединственный канал, селектор/список, нечисловые концы) оставляет
 * обычный runtime path — никаких скрытых подмен семантики. Невалидные
 * концы/пружина бросают ошибки фасада ДО каких-либо побочных эффектов
 * (имя не назначается, generation не создаётся).
 */

import { prefersReduced } from '../compositor/detect.js';
import { validateSurfaceWidth } from './artifact.js';
import { validateSpringForFrameLoop } from '../spring.js';
import { MotionParamError } from '../errors.js';
import { DEFAULT_SPRING } from '../internal/motion-defaults.js';
import type { SpringParams } from '../spring.js';
import { createSurfaceCoordinator, type SurfaceCoordinator } from './coordinator.js';
import {
  startSurfaceTransition,
  type SurfaceControls,
  type SurfaceHostLike,
  type SurfaceInputPolicy,
  type SurfacePseudoModel,
  type SurfaceScrollAnchor,
  type SurfaceTargetLike,
} from './transaction.js';

export interface SurfaceRouteControls extends SurfaceControls {
  play(): void;
  pause(): void;
  seek(tMs: number): void;
  stop(): void;
}

interface LooseOptions {
  readonly layout?: unknown;
  readonly spring?: unknown;
  readonly onFrame?: unknown;
  readonly matchMedia?: unknown;
  readonly requestFrame?: unknown;
  readonly inputPolicy?: unknown;
  readonly scrollAnchor?: unknown;
  readonly commit?: unknown;
  readonly getScroll?: unknown;
  readonly scrollTo?: unknown;
  readonly onInputIntent?: unknown;
  /** Test/host seam: переопределение VT host. */
  readonly host?: unknown;
  /** Test seam: чтение сертифицированной pseudo-модели. */
  readonly readPseudoModel?: unknown;
  /** Test seam: барьер commit. */
  readonly commitBarrier?: unknown;
}

// Один document — одна active generation: координатор ПРИНАДЛЕЖИТ документу
// цели (переходы в iframe и основном документе не вытесняют друг друга).
// WeakMap: документ может быть отсоединён — координатор освобождается с ним.
// Fallback без документа (нет ни ownerDocument, ни globalThis.document) —
// отдельный documentless-координатор, не общий с чьим-либо document-scoped.
const DOCUMENT_COORDINATORS = new WeakMap<object, SurfaceCoordinator>();

function coordinatorFor(doc: object = DOCUMENT_COORDINATORS): SurfaceCoordinator {
  let coordinator = DOCUMENT_COORDINATORS.get(doc);
  if (coordinator === undefined) {
    coordinator = createSurfaceCoordinator();
    DOCUMENT_COORDINATORS.set(doc, coordinator);
  }
  return coordinator;
}

function defaultRequestFrame(cb: (ts?: number) => void): number {
  const g = globalThis as { requestAnimationFrame?: (cb: (ts: number) => void) => number };
  // Timestamp обязан пробрасываться: clock транзакции/observer'а сравнивает
  // доставленные ts с t0 — без него finished не резолвится в реальном браузере.
  // Вызов МЕТОДОМ на globalThis: оторванная ссылка бросает Illegal invocation.
  return typeof g.requestAnimationFrame === 'function'
    ? g.requestAnimationFrame(cb)
    : (setTimeout(() => cb(Date.now()), 16) as unknown as number);
}

// play/pause/seek не существуют для поверхности: движение сертифицировано
// парой CSS-анимаций псевдодерева, у которых нет адресата управления.
// Молчаливый no-op скрывал бы ошибку вызывающего — бросаем типизированно.
function unsupportedSurfaceControl(): never {
  throw new MotionParamError('LM168');
}

interface DocumentLike {
  createElement(tag: 'style'): { textContent: string };
  head: { appendChild(node: unknown): void; removeChild(node: unknown): void };
  documentElement: unknown;
  startViewTransition?(update: () => void | Promise<void>): unknown;
}

interface GlobalWithComputed {
  getComputedStyle?(el: unknown, pseudo?: string): {
    width: string;
    transform: string;
  };
}

// DOM-реализация VT host: style element живёт ровно между inject и terminal
// cleanup; CSS записывается через textContent (CSP без eval/Function).
// injectCss аддитивен: UA-отключение инжектится до startViewTransition,
// effects CSS — после сертификации pseudo-модели (один stylesheet).
// startViewTransition прокидывается только при реальной capability.
function documentSurfaceHost(doc: DocumentLike): SurfaceHostLike {
  let style: { textContent: string } | undefined;
  return {
    startViewTransition: callback<NonNullable<DocumentLike['startViewTransition']>>(doc.startViewTransition)?.bind(doc),
    injectCss(css: string): void {
      if (style !== undefined) {
        style.textContent += `\n${css}`;
        return;
      }
      style = doc.createElement('style');
      style.textContent = css;
      doc.head.appendChild(style);
    },
    removeCss(): void {
      if (style === undefined) return;
      doc.head.removeChild(style);
      style = undefined;
    },
  };
}

// Capability/model эксперимент (после VT ready): group-бокс псевдодерева и
// placement-transform. Ширина парсится из computed style; отсутствие
// псевдоэлемента/функции — недоказанная модель (undefined → snap).
function documentPseudoModelReader(doc: DocumentLike): (name: string) => SurfacePseudoModel | undefined {
  return (name: string): SurfacePseudoModel | undefined => {
    try {
      const { width, transform } = (globalThis as GlobalWithComputed).getComputedStyle!(
        doc.documentElement, `::view-transition-group(${name})`,
      );
      const groupWidth = parseFloat(width);
      if (groupWidth > 0) return {
        groupWidth, placement: !transform || transform === 'none' ? 'translate(0px, 0px)' : transform,
      };
    } catch {
      return undefined;
    }
  };
}

// Считываем каждый host getter ровно один раз, до начала транзакции.
function callback<T extends (...args: never[]) => unknown>(value: unknown): T | undefined {
  return typeof value === 'function' ? value as T : undefined;
}

export function tryRouteSurfaceTransition(
  target: unknown,
  props: Record<string, unknown>,
  options: LooseOptions,
): SurfaceRouteControls | undefined {
  if (options.layout !== 'project') return undefined;

  if (props === null || typeof props !== 'object') return undefined;
  const keys = Object.keys(props);
  if (keys.length !== 1 || keys[0] !== 'width') return undefined;
  const value = props['width'];
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const fromWidth = value[0];
  const toWidth = value[1];
  if (typeof fromWidth !== 'number' || typeof toWidth !== 'number') return undefined;

  // Селектор/список остаются на обычном пути; length может быть hostile getter.
  const el = target as SurfaceTargetLike;
  if (typeof el?.style?.setProperty !== 'function') return undefined;

  // Валидация ДО побочных эффектов: невалидные концы/пружина бросают ошибки
  // фасада, не назначая view-transition-name и не создавая generation.
  validateSurfaceWidth(fromWidth);
  validateSurfaceWidth(toWidth);
  const { spring = DEFAULT_SPRING } = options as { spring?: SpringParams };
  validateSpringForFrameLoop(spring);

  // Фолбэк среды как в обычном runtime path: без него reduced-motion
  // пользователь без явного шва получал бы движение вместо snap.
  const reduced = prefersReduced((options.matchMedia ??
    (globalThis as { matchMedia?: unknown }).matchMedia) as never);
  const requestFrame = callback<typeof defaultRequestFrame>(options.requestFrame) ?? defaultRequestFrame;
  const onFrame = callback<SurfaceRouteOnFrame>(options.onFrame);
  const inputPolicy = options.inputPolicy as SurfaceInputPolicy;
  const scrollAnchor = options.scrollAnchor as SurfaceScrollAnchor;
  const commit = callback<() => void | Promise<void>>(options.commit);
  const getScroll = callback<() => number>(options.getScroll);
  const scrollTo = callback<(position: number) => void>(options.scrollTo);
  const onInputIntent = callback<(handler: () => void) => () => void>(options.onInputIntent);

  // Host и pseudo-модель резолвятся из документа ЦЕЛИ (iframe/вторичный
  // document): global document — только fallback, иначе generated CSS попал
  // бы не в тот head, а startViewTransition шёл на чужом документе.
  const ownerDoc = (el as { ownerDocument?: DocumentLike | null }).ownerDocument;
  const doc = ownerDoc ?? (globalThis as { document?: DocumentLike }).document;
  const override = options.host;
  const host = override !== undefined ? override as SurfaceHostLike : doc && documentSurfaceHost(doc);
  const readPseudoModel = callback<(name: string) => SurfacePseudoModel | undefined>(options.readPseudoModel)
    ?? (doc && documentPseudoModelReader(doc));
  const commitBarrier = callback<() => Promise<void>>(options.commitBarrier);

  // Один document — одна active generation; уникальное bounded имя из
  // монотонной последовательности назначается цели inline (снимается в
  // terminal cleanup транзакции), host — DOM-backed capability experiment.
  const generation = coordinatorFor(doc).begin();
  el.style.setProperty('view-transition-name', generation.viewTransitionName);

  // Синхронный бросок setup (hostile getScroll/capture) не оставляет
  // активного generation и чужого inline-имени: cleanup ДО rethrow.
  let controls: SurfaceControls;
  try {
    controls = startSurfaceTransition(
      el,
      fromWidth,
      toWidth,
      { spring, onFrame, reducedMotion: reduced, inputPolicy, scrollAnchor, commit },
      {
        requestFrame,
        getScroll,
        scrollTo,
        onInputIntent,
        generation,
        host,
        readPseudoModel,
        commitBarrier,
      },
    );
  } catch (error) {
    try { el.style.removeProperty?.('view-transition-name'); } catch { /* цель уничтожена */ }
    generation.skip();
    throw error;
  }
  return Object.assign(controls, {
    // one-shot проекция: play/pause/seek вне контракта поверхности —
    // синхронная типизированная ошибка (LM168), не молчаливый no-op;
    // stop = cancel.
    play: unsupportedSurfaceControl,
    pause: unsupportedSurfaceControl,
    seek: unsupportedSurfaceControl,
    stop: controls.cancel,
  });
}

type SurfaceRouteOnFrame = (frame: {
  readonly time: number;
  readonly progress: number;
  readonly width: number;
  readonly velocity: number;
  readonly delta: number;
}) => void;
