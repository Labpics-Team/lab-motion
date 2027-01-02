/**
 * projection/dom.ts — тонкий DOM-адаптер вложенного FLIP (subpath ./projection).
 *
 * Единственный файл субпутя, знающий про DOM — и то duck-typed и В МОМЕНТ вызова
 * (P2/SSR-safe: импорт не трогает globalThis; node-тесты на tree-shaped фейках).
 *
 * Граница переизмерения (спека §4.0, ключевой фикс класса «замер под transform»:
 * getBoundingClientRect возвращает бокс ПОСЛЕ transform): play() — синхронный JS,
 * paint между шагами не случается:
 *   (а) batch-CLEAR — снять наши инлайны (восстановить сохранённые) у узлов
 *       активного полёта одним проходом ЗАПИСЕЙ;
 *   (б) batch-MEASURE — все getBoundingClientRect + радиусы вторым проходом
 *       ЧТЕНИЙ (один принудительный reflow — неизбежная цена FLIP-границы);
 *   (в) построить дерево (composed-подъём) и стартовать полёт.
 * first-концы при этом НЕ меряются: capture() mid-flight берёт аналитический
 * V(p̂) через controls.boxAt (§4.2) — ноль DOM-чтений под нашим transform, а
 * play() для узлов ВСЁ ЕЩЁ активного полёта шлёт драйверу first: undefined —
 * visual pickup V(p̂)/radii/opacity считается в драйвере на момент play
 * (C⁰ и при отложенном play: пружина между capture и play успела уехать).
 *
 * capture потребляется ОДНОКРАТНО: успешный play() (и cancel()) очищает снимок —
 * повторный play без нового capture бросает ранний MotionParamError (снимок
 * протух: телепорт по нему хуже ошибки), а detached-поддеревья не пинятся
 * ссылками из забытого снимка (retention).
 *
 * Дерево: ближайший проецирующий предок ищется composed-подъёмом
 * assignedSlot → parentElement → getRootNode().host (границы ОТКРЫТЫХ shadow
 * root прозрачны; closed — невидимы, документировано). Подъём тотален к
 * враждебным parent-циклам: пер-play мемо (амортизация O(N+D)
 * вместо O(N·D)); цикл → узел честно считается корнем, НИКОГДА не бросаем.
 *
 * Риски (спека §10): getComputedStyle 8×N — синхронный style recalc (смягчение:
 * шорт-чек border-radius, radius:false, батч чтений до первой записи); чужой
 * inline/CSS-transform на треканном узле — gBCR вернёт визуальный бокс, математика
 * примет его за layout → искажение (matrix-декомпозиция — не-цель v1).
 */

import { MotionParamError } from '../errors.js';
import type { FlipRect } from '../flip/index.js';
import type { RequestFrameFn } from '../motion-value.js';
import type { SpringParams } from '../spring.js';
import { createProjection, type ProjectionPlayNode } from './driver.js';
import type { BoxRadii, CornerRadius, ProjectionFrame } from './geometry.js';

// ─── Публичные типы ──────────────────────────────────────────────────────────

/** Duck-typed минимум (node-тесты на фейках). */
export interface DomProjectionElement {
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
  readonly style: {
    setProperty(n: string, v: string): void;
    removeProperty(n: string): void;
    getPropertyValue(n: string): string;
  };
  readonly parentElement?: DomProjectionElement | null | undefined;
  readonly assignedSlot?: DomProjectionElement | null | undefined;
  /** Нативный Node или структурный root; необязательный host читается адаптером. */
  getRootNode?(): object | null;
}

export interface DomProjectionOptions {
  readonly spring?: SpringParams | undefined;
  readonly clamp?: boolean | undefined; // default false
  readonly requestFrame?: RequestFrameFn | undefined; // default: globalThis.requestAnimationFrame в момент вызова
  readonly matchMedia?: ((q: string) => { matches: boolean }) | undefined;
  /** Снимать радиусы (8 longhand-компонент на узел). Default true. */
  readonly radius?: boolean | undefined;
  /** Page-space шов. Default: defaultView/globalThis scrollX/scrollY под try/catch → {0,0}. */
  readonly getScroll?: (() => { x: number; y: number }) | undefined;
  /** Шов чтения computed-радиусов. Default: globalThis.getComputedStyle в момент вызова. */
  readonly getComputedStyle?:
    | ((el: DomProjectionElement) => { getPropertyValue(n: string): string })
    | undefined;
}

export interface DomProjectionControls {
  /** FIRST-замер набора элементов (page-space + радиусы + прежние инлайны).
   *  Mid-flight: узлы активного полёта → аналитический V(p̂), БЕЗ замера под transform. */
  capture(elements: readonly DomProjectionElement[]): void;
  /** LAST-замер (граница §4.0: batch clear→measure→start), дерево по composed-предкам,
   *  запись style на кадре. play без capture → MotionParamError
   *  `projection.play: call capture(elements) before mutating the DOM`. */
  play(): void;
  /** Снимает наши инлайны (снап в layout), полёт глушится. Без onRest-аналога. */
  cancel(): void;
  readonly playing: boolean;
}

// ─── Швы по умолчанию (DOM резолвится в момент вызова) ───────────────────────

function measureBatch(getScroll: DomProjectionOptions['getScroll']) {
  let x = 0;
  let y = 0;
  try {
    const scroll = getScroll ? getScroll() : { x: globalThis.scrollX, y: globalThis.scrollY };
    if (Number.isFinite(scroll.x)) x = scroll.x;
    if (Number.isFinite(scroll.y)) y = scroll.y;
  } catch {
    x = y = 0;
  }
  return (el: DomProjectionElement): FlipRect | undefined => {
    try {
      const rect = el.getBoundingClientRect();
      return { x: rect.x + x, y: rect.y + y, width: rect.width, height: rect.height };
    } catch {
      return undefined; // Узел исчез между capture и play.
    }
  };
}

type ComputedStyleFn = NonNullable<DomProjectionOptions['getComputedStyle']> | typeof getComputedStyle;

// ─── Парсинг радиусов (спека §3.5: computed longhand'ы, % → px на замере) ────

const RADIUS_LONGHANDS = [
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
] as const;

/** 'Xpx' | 'X%' → px против базы (% — семантика CSS: x-полуось от width, y — от height). */
function parseRadiusToken(token: string, base: number): number | null {
  const percent = token.endsWith('%');
  if (!percent && !token.endsWith('px')) return null;
  const n = Number(token.slice(0, percent ? -1 : -2));
  if (!Number.isFinite(n)) return null;
  return percent ? (n * base) / 100 : n;
}

function readRadii(
  el: DomProjectionElement,
  width: number,
  height: number,
  getCS: ComputedStyleFn,
): BoxRadii | undefined {
  try {
    const cs = getCS(el as HTMLElement);
    // Шорт-чек: border-radius пуст/'0px' → узел без радиусов (ноль работы в полёте).
    const shorthand = cs.getPropertyValue('border-radius');
    if (shorthand === '' || shorthand === '0px') return undefined;
    const corners: CornerRadius[] = [];
    for (const prop of RADIUS_LONGHANDS) {
      const raw = cs.getPropertyValue(prop).trim();
      if (raw === '') return undefined;
      const parts = raw.split(/\s+/);
      if (parts.length > 2) return undefined;
      const x = parseRadiusToken(parts[0], width);
      const y = parseRadiusToken(parts[1] ?? parts[0], height);
      if (x === null || y === null) return undefined;
      corners.push({ x, y });
    }
    return corners as unknown as BoxRadii;
  } catch {
    return undefined; // враждебное состояние DOM — никогда не бросает
  }
}

// ─── Адаптер ─────────────────────────────────────────────────────────────────

type SavedInline = readonly [string, string, string];

interface CapturedEntry {
  readonly id: string;
  readonly first: FlipRect;
  readonly radiiFirst: BoxRadii | undefined;
  readonly saved: SavedInline;
}

interface FlightEntry {
  readonly el: DomProjectionElement;
  readonly saved: SavedInline;
  readonly radiiFirst: BoxRadii | undefined;
  degenerateRestored?: boolean;
}

function restoreProp(
  style: DomProjectionElement['style'],
  name: string,
  saved: string,
): void {
  if (saved === '') style.removeProperty(name);
  else style.setProperty(name, saved);
}

function safeInline(el: DomProjectionElement, name: string): string {
  try {
    return el.style.getPropertyValue(name);
  } catch {
    return '';
  }
}

// Потолок нужен для getter'ов, порождающих бесконечно новых родителей.
const MAX_ANCESTOR_HOPS = 4096;

function composedParent(el: DomProjectionElement): DomProjectionElement | null {
  try {
    const slot = el.assignedSlot;
    if (slot && slot !== el) return slot;
    const parent = el.parentElement;
    if (parent) return parent;
    const root = el.getRootNode?.() as { host?: DomProjectionElement } | null | undefined;
    const host = root?.host;
    return host === el ? null : host ?? null;
  } catch {
    return null;
  }
}

// Один подъём на весь общий путь. Временная метка false отличает цикл
// от уже обработанного корня (null). Пропавшие при замере узлы прозрачны.
type MeasuredNode = ProjectionPlayNode & { parent?: string | null };
function linkParents(measured: Map<DomProjectionElement, MeasuredNode>): void {
  const memo = new Map<DomProjectionElement, string | null | false>();
  const path: DomProjectionElement[] = [];
  for (const el of measured.keys()) {
    if (memo.has(el)) continue;
    let cursor: DomProjectionElement | null = el;
    while (cursor && !memo.has(cursor) && path.length <= MAX_ANCESTOR_HOPS) {
      memo.set(cursor, false);
      path.push(cursor);
      cursor = composedParent(cursor);
    }
    const known = cursor && memo.get(cursor);
    // Beyond the traversal limit cursor has not been checked for cycles.
    let parent = cursor && known !== undefined && known !== false ? measured.get(cursor)?.id ?? known : null;
    while (path.length) {
      const item = path.pop()!;
      memo.set(item, parent);
      const node = measured.get(item);
      if (node) {
        node.parent = parent;
        if (known !== false) parent = node.id;
      }
    }
  }
}

/** Создать DOM-контроллер проекции: capture → (мутация потребителя) → play. */
export function createDomProjection(options?: DomProjectionOptions): DomProjectionControls {
  const radius = options?.radius !== false;
  const getScroll = options?.getScroll;
  const requestFrame = options?.requestFrame ?? (typeof globalThis.requestAnimationFrame === 'function'
    ? (cb: (ts?: number) => void) => globalThis.requestAnimationFrame(cb)
    : undefined);

  const radiiOf = (el: DomProjectionElement, rect: FlipRect): BoxRadii | undefined => {
    if (!radius) return undefined;
    const getCS = options?.getComputedStyle ?? globalThis.getComputedStyle;
    return typeof getCS === 'function' ? readRadii(el, rect.width, rect.height, getCS) : undefined;
  };

  /** Стабильные id элементов (переживают повторные capture — ключ continuity драйвера). */
  const ids = new WeakMap<DomProjectionElement, string>();
  let nextId = 0;
  const idOf = (el: DomProjectionElement): string => {
    let id = ids.get(el);
    if (id === undefined) {
      id = `n${nextId++}`;
      ids.set(el, id);
    }
    return id;
  };

  let captured: Map<DomProjectionElement, CapturedEntry> | null = null;
  let flightEls: Map<string, FlightEntry> | null = null;

  const writeFrames = (frames: readonly ProjectionFrame[]): void => {
    if (flightEls === null) return;
    for (const frame of frames) {
      const entry = flightEls.get(frame.id);
      if (entry === undefined) continue;
      const style = entry.el.style;
      if (frame.degenerate) {
        // Вырожденный anchor: transform не применять — вернуть прежний инлайн.
        // Degenerate — константа полёта: restore один раз, не каждый кадр.
        if (!entry.degenerateRestored) {
          restoreProp(style, 'transform', entry.saved[0]);
          entry.degenerateRestored = true;
        }
      } else {
        style.setProperty(
          'transform',
          `translate(${frame.tx}px, ${frame.ty}px) scale(${frame.sx}, ${frame.sy})`,
        );
      }
      const radii = frame.radii;
      if (radii !== undefined) {
        style.setProperty(
          'border-radius',
          `${radii[0].x}px ${radii[1].x}px ${radii[2].x}px ${radii[3].x}px / ` +
            `${radii[0].y}px ${radii[1].y}px ${radii[2].y}px ${radii[3].y}px`,
        );
      }
    }
  };

  /** Один проход restore наших инлайнов узла (rest/cancel и batch-clear play). */
  const restoreEntry = (entry: FlightEntry): void => {
    const saved = entry.saved;
    restoreProp(entry.el.style, 'transform', saved[0]);
    restoreProp(entry.el.style, 'transform-origin', saved[1]);
    restoreProp(entry.el.style, 'border-radius', saved[2]);
  };

  /** Restore сохранённых инлайнов + очистка состояния полёта (rest и cancel). */
  const restoreAll = (): void => {
    if (flightEls === null) return;
    for (const entry of flightEls.values()) restoreEntry(entry);
    flightEls = null;
  };

  const controls = createProjection({
    spring: options?.spring,
    clamp: options?.clamp,
    requestFrame,
    matchMedia: options?.matchMedia,
    onFrame: writeFrames,
    onRest: restoreAll,
  });

  return {
    capture(elements: readonly DomProjectionElement[]): void {
      const measure = measureBatch(getScroll);
      const map = new Map<DomProjectionElement, CapturedEntry>();
      for (const el of elements) {
        if (map.has(el) || typeof el?.getBoundingClientRect !== 'function') continue;
        const id = idOf(el);
        const active = controls.playing ? flightEls?.get(id) : undefined;
        const first = active ? controls.boxAt(id) : measure(el);
        if (!first) continue;
        map.set(el, {
          id,
          first,
          radiiFirst: active ? active.radiiFirst : radiiOf(el, first),
          saved: active?.saved ?? [
            safeInline(el, 'transform'),
            safeInline(el, 'transform-origin'),
            safeInline(el, 'border-radius'),
          ],
        });
      }
      captured = map;
    },

    play(): void {
      if (captured === null) {
        throw new MotionParamError('LM077');
      }

      // (а) batch-CLEAR: наши инлайны узлов активного полёта — одним проходом записей
      // (восстановление инлайнов = замер ниже видит чистый layout и чистые радиусы).
      if (flightEls !== null) {
        for (const entry of flightEls.values()) restoreEntry(entry);
      }

      // (б) batch-MEASURE: только чтения (один принудительный reflow).
      const measure = measureBatch(getScroll);
      const measured = new Map<DomProjectionElement, MeasuredNode>();
      const next = new Map<string, FlightEntry>();
      for (const [el, { id, first, saved, radiiFirst }] of captured) {
        const last = measure(el);
        if (!last) continue;
        // Без начальных радиусов канал не активен: лишний getComputedStyle не нужен.
        const end = radiiFirst && radiiOf(el, last);
        const radii = radiiFirst && end && { first: radiiFirst, last: end };
        measured.set(el, {
          id,
          // Если полёт ещё жив, драйвер берёт положение на момент play, не capture.
          first: controls.playing && flightEls?.has(id) ? undefined : first,
          last,
          radii,
        });
        next.set(id, { el, saved, radiiFirst: radii?.first });
      }
      linkParents(measured);
      flightEls = next;
      controls.play([...measured.values()]);

      // Записи transform-origin '0 0' (жёсткий контракт формул, P5) — ПОСЛЕ
      // успешного controls.play (createProjector внутри): любой будущий бросок
      // валидации не оставит наших инлайнов. Paint между шагами не случается
      // (синхронный JS). Синхронный finish (нет rAF / reduce) уже восстановил
      // инлайны и обнулил flightEls — origin тогда не пишем.
      if (flightEls !== null) {
        for (const el of measured.keys()) el.style.setProperty('transform-origin', '0 0');
      }

      // Снимок потреблён ОДНОКРАТНО: повторный play без нового capture —
      // ранний MotionParamError выше (телепорт по протухшему снимку хуже
      // ошибки), detached-поддеревья не пинятся ссылками из снимка.
      captured = null;
    },

    cancel(): void {
      controls.cancel();
      restoreAll(); // снап в конечный layout; идемпотентен (flightEls → null)
      captured = null; // снимок недействителен: следующий play требует capture
    },

    get playing(): boolean {
      return controls.playing;
    },
  };
}
