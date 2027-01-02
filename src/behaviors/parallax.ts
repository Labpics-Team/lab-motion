import { remember } from '../motion/pointer.js';

// Keep the headless state cascade importable without lib.dom. Only a browser
// provides an HTML element; in a server-only project this parameter is never.
type Layer = typeof globalThis extends { HTMLElement: { prototype: infer T } } ? T : never;
const active = /* @__PURE__ */ new WeakSet<Layer>();
const offset = '--lab-motion-parallax';

/** A dedicated plane. A gain of 0.5 moves half as far; larger gains paint in front. */
export function createParallax(container: Layer, layers: Iterable<readonly [Layer, number]>): {
  move(x: number, y?: number): void;
  dispose(): void;
} {
  const view = container.ownerDocument.defaultView;
  if (!view || !(container instanceof view.HTMLElement)) throw new TypeError('parallax: expected an HTML container');
  const gains = new Map<Layer, number>();
  for (const [node, gain] of layers) {
    if (gains.has(node)) throw new TypeError('parallax: duplicate layer');
    if (!Number.isFinite(gain)) throw new RangeError('parallax: expected a finite gain');
    gains.set(node, gain);
  }
  for (const node of gains.keys()) {
    if (!(node instanceof view.HTMLElement) || node.parentElement !== container || active.has(node)) {
      throw new TypeError('parallax: use unbound direct HTML children');
    }
  }
  if (active.has(container)) throw new TypeError('parallax: plane already in use');
  const css = view.getComputedStyle(container);
  if (css.overflow !== 'visible' || Number(css.opacity) < 1 || css.filter !== 'none' || css.perspective !== 'none' ||
      css.isolation === 'isolate' || css.clipPath !== 'none' || css.mixBlendMode !== 'normal' ||
      /paint|strict|content/.test(css.contain)) {
    throw new TypeError('parallax: use a dedicated 3D plane; put clipping, opacity, perspective and effects on an outer wrapper');
  }

  // Windows WebKit parses matrix3d and preserve-3d but renders a flat scene.
  // In flat renderers scale a single inherited translation, undoing the scale on each layer.
  const depth = view.matchMedia('(-webkit-transform-3d)').matches;
  const order = depth ? null : new Map([...new Set(gains.values())].sort((a, b) => a - b).map((gain, i) => [gain, i]));
  const style = container.style;
  const reset = [remember(style, 'transform'), remember(style, depth ? 'transform-style' : offset)];
  const saved = new Map<Layer, () => void>();
  active.add(container);
  style.transform = 'none';
  if (depth) {
    // The shear moves a layer by x * (gain - originZ). Our zero is the plane.
    reset.push(remember(style, 'transform-origin'));
    style.setProperty('transform-origin', '0 0', 'important');
    style.transformStyle = 'preserve-3d';
  } else style.setProperty(offset, 'translate(0px,0px)');
  for (const [node, gain] of gains) {
    active.add(node);
    const layer = node.style;
    // Сохраняем только заданные стили. Обычным слоям достаточно снять наши свойства.
    if (layer.transform || (order && layer.zIndex)) {
      const transform = remember(layer, 'transform');
      const z = order && remember(layer, 'z-index');
      saved.set(node, () => { transform(); z?.(); });
    }
    if (order) {
      layer.zIndex = String(order.get(gain));
      layer.transform = gain ? `scale(${gain}) var(${offset}) scale(${1 / gain})` : 'none';
    } else layer.transform = `translateZ(${gain}px)`;
  }
  return {
    move(x, y = 0) {
      if (!reset.length) return;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('parallax: expected finite coordinates');
      if (depth) style.transform = `matrix3d(1,0,0,0,0,1,0,0,${x},${y},1,0,0,0,0,1)`;
      else style.setProperty(offset, `translate(${x}px,${y}px)`);
    },
    dispose() {
      if (!reset.length) return;
      active.delete(container);
      for (const node of gains.keys()) {
        active.delete(node);
        const restore = saved.get(node);
        if (restore) restore();
        else {
          node.style.transform = '';
          if (!depth) node.style.zIndex = '';
        }
      }
      gains.clear();
      saved.clear();
      for (const restore of reset) restore();
      reset.length = 0;
    },
  };
}
