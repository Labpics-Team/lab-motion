import type { Disposable } from './types.js';

type Axis = 'x' | 'y' | 'both';
export interface PointerPoint {
  readonly x: number;
  readonly y: number;
  /** Секунды от начала отсчёта времени документа. */
  readonly t: number;
  readonly event: PointerEvent;
}
export interface PointerGesture {
  readonly axis?: Axis;
  /** Верните false, чтобы пропустить это нажатие. */
  pointerDown(point: PointerPoint): void | false;
  pointerMove(point: PointerPoint): void;
  pointerUp(point: PointerPoint, view: Window | null): void;
  pointerCancel(t: number, event?: Event): void;
  stop?(): void;
}
export interface PointerBinding extends Disposable {
  readonly active: boolean;
  readonly signal: AbortSignal;
  cancel(): void;
}

const installed = /* @__PURE__ */ new WeakMap<EventTarget, AbortController>();

// Клик по картинке принадлежит её кнопке. У вложенной кнопки своя привязка.
export function clickHandle(event: MouseEvent): EventTarget | undefined {
  return event.composedPath().find(installed.has, installed);
}

const taken = /* @__PURE__ */ new WeakSet<PointerEvent>();

export function remember(style: CSSStyleDeclaration, key: string): () => void {
  const value = style.getPropertyValue(key), priority = style.getPropertyPriority(key);
  return () => style.setProperty(key, value, priority);
}

/** На одной ручке живёт один жест. Снимаем захват до вызова кода компонента. */
export function bindPointer(handle: HTMLElement, gesture: PointerGesture): PointerBinding {
  const previous = installed.get(handle);
  const events = new AbortController();
  const { signal } = events;
  // При снятии старой привязки приложение может успеть поставить следующую.
  installed.set(handle, events);
  previous?.abort();
  const doc = handle.ownerDocument;
  let interrupt: (() => void) | undefined;
  function down(first: PointerEvent): void {
    if (interrupt || !first.isPrimary || first.button !== 0 || taken.has(first)) return;
    const id = first.pointerId;
    handle.setPointerCapture(id);
    const hold = new AbortController();
    const options = { signal: hold.signal, capture: true };
    let last = first;
    function release(): void {
      interrupt = undefined;
      hold.abort();
      if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    }
    function cancel(event?: Event): void {
      release();
      gesture.pointerCancel((event?.timeStamp ?? performance.now()) / 1000, event);
    }
    function follow(event: PointerEvent): void {
      if (event !== first && event.type === 'pointerdown') {
        if (event.isPrimary && (event.pointerType === first.pointerType || !handle.hasPointerCapture(id))) cancel(event);
        return;
      }
      if (event.pointerId !== id) return;
      const up = event.type === 'pointerup';
      // Первое движение после отпускания за окном уже не принадлежит жесту.
      if (event !== first && !up && (event.type !== 'pointermove' || !(event.buttons & 1))) return cancel(event);
      const p = { x: event.clientX, y: event.clientY, t: event.timeStamp / 1000, event };
      try {
        if (event === first) {
          if (gesture.pointerDown(p) === false) release();
          else taken.add(first);
          return;
        }
        if (!up || last.clientX !== p.x || last.clientY !== p.y) gesture.pointerMove(p);
        last = event;
        if (up && !hold.signal.aborted) {
          release();
          gesture.pointerUp(p, doc.defaultView);
        }
      } catch (error) {
        if (!hold.signal.aborted) cancel();
        throw error;
      }
    }
    interrupt = cancel;
    // В браузере setPointerCapture иногда возвращается без захвата.
    // Подписки документа живут ровно одно нажатие.
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      doc.addEventListener(type, follow, options);
    }
    doc.defaultView?.addEventListener('blur', cancel, { signal: hold.signal });
    handle.addEventListener('dragstart', e => e.preventDefault(), options);
    follow(first);
  }
  function cancel(): void { interrupt?.(); }
  if (!signal.aborted) {
    const { axis } = gesture;
    const reset = axis && remember(handle.style, 'touch-action');
    if (axis) handle.style.touchAction = (axis === 'x' ? 'pan-y ' : axis === 'y' ? 'pan-x ' : '') + 'pinch-zoom';
    handle.addEventListener('pointerdown', down, { signal });
    signal.addEventListener('abort', () => {
      if (installed.get(handle) === events) installed.delete(handle);
      reset?.();
      try { cancel(); } finally { gesture.stop?.(); }
    }, { once: true });
  }
  return { signal, dispose: () => events.abort(), cancel, get active() { return !!interrupt; } };
}
