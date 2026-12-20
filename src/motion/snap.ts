import { createInputVelocityTracker, type InputVelocityTracker } from '../internal/velocity-tracker.js';
import { failMotion, number } from './model.js';
import { settle, SETTLE_MS } from './settle.js';
import type { Disposable } from './types.js';

const installed = /* @__PURE__ */ new WeakMap<HTMLElement, () => void>();

type Stop = 0 | 1;
type Pair = readonly [number, number];
export type SnapLayer = readonly [Element, {
  readonly x?: Pair;
  readonly y?: Pair;
  readonly scale?: Pair;
  readonly opacity?: Pair;
}];
export interface SnapOptions {
  readonly axis?: 'x' | 'y';
  readonly initial?: Stop;
  /** Путь от первой позы ко второй в экранных пикселях. По умолчанию измеряется в точке захвата. */
  readonly distance?: number;
  readonly onChange?: (stop: Stop) => void;
}
export interface Snap extends Disposable {
  to(stop: Stop): void;
}

interface Grip {
  _id: number;
  _type: string;
  _start: number;
  _cross: number;
  _from: number;
  _distance: number;
  _curve: number;
  _moved: boolean;
  _direction: number;
  _peak: number;
  _time: number;
  _tracker: InputVelocityTracker;
}

function frames([, pose]: SnapLayer): Keyframe[] {
  const { x, y, scale, opacity } = pose;
  return [0, 1].map(i => {
    const frame: Keyframe = {};
    if (x || y) frame.translate = `${x ? number(x[i], 'x') : 0}px ${y ? number(y[i], 'y') : 0}px`;
    if (scale) frame.scale = number(scale[i], 'scale', 0);
    if (opacity) {
      frame.opacity = number(opacity[i], 'opacity', 0);
      if (frame.opacity > 1) failMotion('opacity: 0…1');
    }
    if (!Object.keys(frame).length) failMotion('snap: x, y, scale, opacity');
    return frame;
  });
}

/** Перетащить компонент между двумя позами и подхватить его во время перехода. */
export function snap(
  handle: HTMLElement,
  layers: readonly SnapLayer[],
  { axis, initial = 0, distance, onChange }: SnapOptions = {},
): Snap {
  const first = layers[0]?.[1];
  axis ??= first?.x && !first.y ? 'x' : 'y';
  if (!layers.length || (axis !== 'x' && axis !== 'y') || (initial !== 0 && initial !== 1)
    || (distance !== undefined && !number(distance, 'distance'))) failMotion('snap: layers, axis, initial, distance');
  const horizontal = axis === 'x';
  const client = horizontal ? 'clientX' : 'clientY';
  const cross = horizontal ? 'clientY' : 'clientX';
  const edge = horizontal ? 'left' : 'top';
  const size = horizontal ? 'width' : 'height';
  const poses = layers.map(frames);
  // Сначала проверяем новую раскладку, затем возвращаем исходный CSS до его снимка.
  installed.get(handle)?.();
  const restore: Array<() => void> = [];
  function remember(style: CSSStyleDeclaration, key: string): void {
    const value = style.getPropertyValue(key), priority = style.getPropertyPriority(key);
    restore.push(() => style.setProperty(key, value, priority));
  }
  const parts = layers.map(([target], i) => {
    const style = (target as HTMLElement).style, pose = poses[i]!;
    for (const key of Object.keys(pose[0]!)) remember(style, key);
    const effect = new KeyframeEffect(target, pose, { duration: SETTLE_MS, fill: 'both' });
    return { _target: target, _style: style, _pose: pose, _animation: new Animation(effect, handle.ownerDocument.timeline) };
  });
  const clock = parts[0]!._animation;
  const events = new AbortController();
  const { signal } = events;
  remember(handle.style, 'touch-action');
  handle.style.touchAction = horizontal ? 'pan-y pinch-zoom' : 'pan-x pinch-zoom';
  let goal = initial, dragged = false;
  let grip: Grip | undefined;
  let flight: ReturnType<typeof settle> | undefined;
  const position = (): number => clock.effect!.getComputedTiming().progress ?? goal;
  function rest(stop?: Stop): void {
    for (const part of parts) {
      part._animation.cancel();
      if (stop !== undefined) {
        Object.assign(part._style, part._pose[stop]);
        if (flight) part._animation.effect!.updateTiming({ easing: 'linear' });
      }
    }
    if (stop === undefined) for (const reset of restore) reset();
    flight = undefined;
    // Отменяем только свои переходы и только после всех записей. Иначе
    // CSS transition:all может второй раз проиграть закончившийся путь.
    for (const part of parts) {
      for (const a of part._target.getAnimations()) {
        if ('transitionProperty' in a && Object.hasOwn(part._pose[0]!, String(a.transitionProperty))) a.cancel();
      }
    }
  }
  function seek(p: number): void {
    for (const { _animation: animation } of parts) animation.currentTime = p * SETTLE_MS;
  }
  const host = handle.ownerDocument.defaultView;
  function cancel(): void { if (grip) go(goal, 0); }
  function release(): void {
    const id = grip?._id;
    grip = undefined;
    if (id !== undefined) {
      host?.removeEventListener('blur', cancel);
      if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    }
  }
  function go(stop: Stop, velocity?: number): void {
    if (signal.aborted || (stop === goal && !grip)) return;
    if (stop !== 0 && stop !== 1) failMotion('snap: 0 | 1');
    release();
    const p = position();
    const changed = goal !== stop;
    goal = stop;
    if (p === stop || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rest(goal);
    } else {
      velocity ??= flight?.speed(Number(clock.currentTime)) ?? 0;
      flight = settle(p, stop, velocity);
      for (const { _animation: animation } of parts) {
        animation.effect!.updateTiming({ easing: flight.easing });
        animation.currentTime = 0;
        animation.play();
      }
    }
    if (changed) onChange?.(stop);
  }

  // У растущей обложки каждая точка проходит свой путь. Читаем геометрию
  // только при захвате и возвращаем позу до того, как браузер нарисует кадр.
  function travel(target: Element, start: number, p: number): Pair {
    if (distance !== undefined) return [distance, 0];
    const before = target.getBoundingClientRect();
    const fraction = before[size] ? (start - before[edge]) / before[size] : 0;
    function slope(step: number): number {
      seek(p + step);
      const after = target.getBoundingClientRect();
      return (after[edge] - before[edge] + fraction * (after[size] - before[size])) / step;
    }
    const step = p < .5 ? 1 - p : -p;
    const path = slope(step);
    // Масштаб предка умножается на перемещение потомка. Для квадратичного
    // пути хватает одной дополнительной точки, если он не меняет направление.
    if (parts.some(part => part._pose[0]!.scale !== part._pose[1]!.scale
      && part._target !== target && part._target.contains(target))) {
      const curve = 2 * (path - slope(step / 2)) / step;
      const tangent = path - curve * step;
      if ((tangent - 2 * curve * p) * path > 0 && (tangent + 2 * curve * (1 - p)) * path > 0) {
        seek(p);
        return [tangent, curve];
      }
    }
    seek(p);
    const main = parts[0]!._target;
    if (Math.abs(path) < 1 && target !== main) return travel(main, start, p);
    return [Math.abs(path) >= 1 ? path : before[size] || 1, 0];
  }
  function down(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0) return;
    if (grip) {
      if (grip._type !== event.pointerType && handle.hasPointerCapture(grip._id)) return;
      release();
    }
    dragged = false;
    handle.setPointerCapture(event.pointerId);
    const from = position(), start = event[client];
    if (flight) {
      for (const { _animation: animation } of parts) {
        animation.pause();
        animation.effect!.updateTiming({ easing: 'linear' });
      }
      flight = undefined;
    }
    seek(from);
    host?.addEventListener('blur', cancel);
    const tracker = createInputVelocityTracker();
    const time = event.timeStamp / 1000;
    tracker.push(from, time);
    const [path, curve] = travel(event.target as Element, start, from);
    grip = {
      _id: event.pointerId, _type: event.pointerType, _start: start, _cross: event[cross], _from: from, _distance: path, _curve: curve,
      _tracker: tracker, _moved: false, _direction: 0, _time: time, _peak: from,
    };
  }
  function move(event: PointerEvent): void {
    if (!grip || grip._id !== event.pointerId) return;
    // После отпускания вне окна первым может прийти движение без нажатия.
    if (event.type === 'pointermove' && event.pointerType && !event.buttons) {
      return go(grip._moved ? (position() >= .5 ? 1 : 0) : goal, 0);
    }
    const delta = event[client] - grip._start;
    if (!grip._moved && Math.abs(delta) < 4) {
      if (Math.abs(event[cross] - grip._cross) >= 4) dragged = true;
      return;
    }
    dragged = grip._moved = true;
    const a = grip._distance, b = grip._curve;
    const raw = grip._from + (b
      ? 2 * delta / (a + Math.sign(a) * Math.sqrt(Math.max(0, a * a + 4 * b * delta)))
      : delta / a);
    const p = Math.min(1, Math.max(0, raw));
    // На краю не копим лишний ход. Разворот сразу ведёт компонент назад.
    if (raw !== p) {
      const step = p - grip._from;
      grip._start = event[client] - step * (a + b * step);
    }
    const advance = p - grip._peak, time = event.timeStamp / 1000;
    if (advance * grip._direction < 0 && Math.abs(advance * grip._distance) >= 4) {
      grip._tracker = createInputVelocityTracker();
      grip._tracker.push(grip._peak, grip._time);
      grip._direction = 0;
    }
    if (advance * grip._direction >= 0) {
      if (advance) grip._direction = Math.sign(advance);
      grip._peak = p;
      grip._time = time;
    }
    grip._tracker.push(p, time);
    seek(p);
  }
  function up(event: PointerEvent): void {
    if (!grip || grip._id !== event.pointerId) return;
    if (event.type !== 'pointerup') return go(goal, 0);
    move(event);
    if (!grip._moved) return go(dragged ? goal : goal ? 0 : 1, 0);
    const v = grip._tracker.velocity();
    go(position() + v * .18 >= .5 ? 1 : 0, v);
  }

  rest(goal);
  clock.onfinish = clock.oncancel = () => {
    if (flight && (clock.playState === 'finished' || clock.playState === 'idle')) rest(goal);
  };
  const pointer = (kind: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture',
    listener: (event: PointerEvent) => void) => handle.addEventListener(kind, listener, { signal });
  pointer('pointerdown', down);
  pointer('pointermove', move);
  pointer('pointerup', up);
  pointer('pointercancel', up);
  pointer('lostpointercapture', up);
  handle.addEventListener('dragstart', event => { if (grip) event.preventDefault(); }, { signal });
  handle.addEventListener('click', event => {
    if (!event.detail) go(goal ? 0 : 1);
    else if (dragged) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { signal, capture: true });
  function dispose(): void {
    if (signal.aborted) return;
    events.abort();
    installed.delete(handle);
    release();
    clock.onfinish = clock.oncancel = null;
    rest();
  }
  installed.set(handle, dispose);
  return { to: stop => go(stop), dispose };
}
