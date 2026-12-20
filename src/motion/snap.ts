import { bindPointer, clickHandle, remember, type PointerPoint } from './pointer.js';
import { failMotion, number } from './model.js';
import { settle, SETTLE_MS } from './settle.js';
import type { Disposable } from './types.js';

type Stop = 0 | 1;
type Pair = readonly [number, number];
type Locate = (coordinate: number) => number;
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

const VELOCITY_RATE = 25; // Отклик за 40 мс

interface Grip {
  _start: PointerPoint;
  _progress: Locate;
  _coordinate: number;
  _velocity: number;
  _peak: number;
  _time: number;
}

function frames([target, pose]: SnapLayer): Keyframe[] {
  const { x, y, scale, opacity } = pose;
  if (!target || !('style' in target) || (!x && !y && !scale && !opacity)) failMotion('snap: [el,{y:[0,1]}]');
  return [0, 1].map(i => {
    const frame: Keyframe = {};
    if (x || y) frame.translate = `${x ? number(x[i], 'x') : 0}px ${y ? number(y[i], 'y') : 0}px`;
    if (scale) frame.scale = number(scale[i], 'scale', 0);
    if (opacity) {
      frame.opacity = number(opacity[i], 'opacity', 0);
      if (frame.opacity > 1) failMotion('opacity: 0…1');
    }
    return frame;
  });
}

// На краю не копим лишний ход. Разворот сразу ведёт компонент назад.
function travel(origin: number, span: number, invert?: (t: number) => number): Locate {
  return (coordinate: number) => {
    const raw = (coordinate - origin) / span;
    const t = Math.min(1, Math.max(0, raw));
    if (t !== raw) origin = coordinate - t * span;
    return invert && t > 0 && t < 1 ? invert(t) : t;
  };
}

/** Перетащить компонент между двумя позами и подхватить его во время перехода. */
export function snap(
  handle: HTMLElement,
  layers: readonly SnapLayer[],
  { axis: requested, initial = 0, distance, onChange }: SnapOptions = {},
): Snap {
  const first = layers[0]?.[1];
  const axis = requested ?? (first?.x && !first.y ? 'x' : 'y');
  if (!layers.length || (axis !== 'x' && axis !== 'y') || (initial !== 0 && initial !== 1)
    || (distance !== undefined && !number(distance, 'distance'))) failMotion('snap: layers, axis, initial, distance');
  const horizontal = axis === 'x';
  const cross = horizontal ? 'y' : 'x';
  const edge = horizontal ? 'left' : 'top';
  const size = horizontal ? 'width' : 'height';
  const parts = layers.map(layer => {
    const target = layer[0] as HTMLElement, pose = frames(layer);
    const effect = new KeyframeEffect(target, pose, { duration: SETTLE_MS, fill: 'both' });
    return { _target: target, _pose: pose, _animation: new Animation(effect, handle.ownerDocument.timeline) };
  });
  const clock = parts[0]!._animation;
  // Сначала проверяем новую раскладку, затем возвращаем исходный CSS до его снимка.
  const input = bindPointer(handle, {
    axis, pointerDown: down, pointerMove: move, pointerUp: up,
    pointerCancel(_, event) {
      if (grip) go(event?.type === 'pointermove' && dragAxis === axis ? (position() >= .5 ? 1 : 0) : goal, 0);
    },
    stop() {
      grip = undefined;
      clock.onfinish = clock.oncancel = null;
      rest();
    },
  });
  const { signal, dispose } = input;
  const restore = parts.flatMap(part => Object.keys(part._pose[0]!).map(key => remember(part._target.style, key)));
  let goal = initial;
  let dragAxis: 'x' | 'y' | undefined;
  let grip: Grip | undefined;
  let flight: ReturnType<typeof settle> | undefined;
  const position = (): number => clock.effect!.getComputedTiming().progress ?? goal;
  function rest(stop?: Stop): void {
    for (const part of parts) {
      part._animation.cancel();
      if (stop !== undefined) {
        Object.assign(part._target.style, part._pose[stop]);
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
  function go(stop: Stop, velocity?: number): void {
    if (signal.aborted || (stop === goal && !grip)) return;
    if (stop !== 0 && stop !== 1) failMotion('snap: 0 | 1');
    grip = undefined;
    input.cancel();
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

  // Путь точки под пальцем — многочлен. Каждый масштаб предка
  // увеличивает степень на один. Читаем геометрию только при захвате.
  function path(target: Element, start: number, p: number): Locate {
    if (distance !== undefined) return travel(start - p * distance, distance);
    const before = target.getBoundingClientRect();
    const fraction = before[size] ? (start - before[edge]) / before[size] : 0;
    function project(t: number): number {
      if (p === t) return start;
      seek(t);
      const rect = target.getBoundingClientRect();
      return rect[edge] + fraction * rect[size];
    }
    let n = 1;
    for (const part of parts) {
      if (part._pose[0]!.scale !== part._pose[1]!.scale
        && part._target !== target && part._target.contains(target)) n++;
    }
    if (n > 1) {
      // Узлы Чебышёва сдерживают ошибку округления экранных координат.
      const nodes = Array.from({ length: n + 1 }, (_, i) => (1 - Math.cos(Math.PI * i / n)) / 2);
      const x = nodes.map(project);
      const origin = x[0]!, span = x[n]! - origin;
      if (Math.abs(span) >= 1 && x.every((v, i) => !i || (v - x[i - 1]!) * span >= 0)) {
        seek(p);
        // Разделённые разности Ньютона. Во время движения обращаем
        // монотонный участок в памяти, не заставляя браузер считать раскладку.
        for (let k = 1; k <= n; k++) {
          for (let j = n; j >= k; j--) x[j] = (x[j]! - x[j - 1]!) / (nodes[j]! - nodes[j - k]!);
        }
        return travel(origin, span, q => {
          let low = 0, high = 1;
          for (let i = 0; i < 20; i++) {
            const t = (low + high) / 2;
            let v = 0;
            for (let j = n; j > 0; j--) v = (v + x[j]!) * (t - nodes[j - 1]!);
            if (v / span < q) low = t;
            else high = t;
          }
          return (low + high) / 2;
        });
      }
    }
    const end = p < .5 ? 1 : 0;
    let span = (project(end) - start) / (end - p);
    seek(p);
    if (Math.abs(span) < 1) {
      const main = parts[0]!._target;
      if (target !== main) return path(main, start, p);
      span = before[size] || 1;
    }
    return travel(start - p * span, span);
  }
  function down(point: PointerPoint): void {
    dragAxis = undefined;
    const from = position(), start = point[axis];
    if (flight) {
      for (const { _animation: animation } of parts) {
        animation.pause();
        animation.effect!.updateTiming({ easing: 'linear' });
      }
      flight = undefined;
    }
    seek(from);
    grip = {
      _start: point, _coordinate: start,
      _progress: path(point.event.target as Element, start, from),
      _velocity: 0, _time: point.t, _peak: from,
    };
  }
  function move(point: PointerPoint): void {
    if (!grip) return;
    const delta = point[axis] - grip._start[axis];
    if (dragAxis !== axis && Math.abs(delta) < 4) {
      if (Math.abs(point[cross] - grip._start[cross]) >= 4) dragAxis = cross;
      return;
    }
    dragAxis = axis;
    const p = grip._progress(point[axis]);
    seek(p);
    const step = p - grip._peak;
    if (step * grip._velocity < 0) {
      if (Math.abs(point[axis] - grip._coordinate) < 4) return;
      grip._velocity = 0;
    }
    // Интегрируем скорость между соседними точками. При совпадении времён
    // предел (1 − exp(−k·dt)) / dt равен k. Историю событий хранить не нужно.
    const dt = point.t - grip._time;
    const keep = Math.exp(-VELOCITY_RATE * dt);
    grip._velocity = grip._velocity * keep + step * (dt > 0 ? (1 - keep) / dt : VELOCITY_RATE);
    grip._peak = p;
    grip._time = point.t;
    grip._coordinate = point[axis];
  }
  function up(point: PointerPoint): void {
    if (!grip) return;
    if (dragAxis !== axis) return go(dragAxis ? goal : goal ? 0 : 1, 0);
    const v = grip._velocity * Math.exp(-VELOCITY_RATE * (point.t - grip._time));
    go(position() + v * .18 >= .5 ? 1 : 0, v);
  }

  if (!signal.aborted) rest(goal);
  clock.onfinish = clock.oncancel = () => {
    if (flight && (clock.playState === 'finished' || clock.playState === 'idle')) rest(goal);
  };
  handle.addEventListener('click', event => {
    if (clickHandle(event) !== handle) return;
    if (!event.detail) go(goal ? 0 : 1);
    else if (dragAxis) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { signal, capture: true });
  return { to: stop => go(stop), dispose };
}
