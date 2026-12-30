// Цель сразу в стиле, движение как сумма затуханий, часы и цвета у браузера.
type Vec = number[];
interface Curve { ms: number; css: string; left: number[]; spring: boolean }
interface Term { d: Vec; at: number; c: Curve }
interface State { el: HTMLElement; prop: string; goal: Vec; terms: Term[]; base: number; run?: Animation | undefined; own?: Handle | undefined; quiet: number; hit: number }
export interface Options { response?: number; bounce?: number; duration?: number; ease?: string; delay?: number; stagger?: number }

const N = 48;
const curves = new Map<string, Curve>();
const states = new WeakMap<Element, Record<string, State>>();
const live = new Set<State>();
const axes: Record<string, [string, number]> = { x: ['translate', 0], y: ['translate', 1] };
const units: Record<string, string> = { translate: 'px', rotate: 'deg', scale: '', opacity: '' };
const clock = () => document.timeline.currentTime as number;
const BATCH = 64;

// Номер заявки rAF растёт на единицу у всей страницы. Лишние номера между
// нашими вызовами выдают чужой цикл, а своего кадра это не требует. Счёт идёт
// с загрузки страницы, поэтому ответ есть уже у первого запуска.
let ticket = 0, stamp = 0, mine = 0, crowded = false;
const frame = () => { mine++; requestAnimationFrame(tick); };
function sense(now: number): void {
  if (now - stamp < 100) return;
  const id = requestAnimationFrame(() => {});
  cancelAnimationFrame(id);
  crowded = (id - ticket - mine - 1) / (now - stamp) > 0.03;
  ticket = id; stamp = now; mine = 0;
}

/** Остаток пути 1 → 0. Одна таблица на все расстояния, цели и перехваты. */
function curve({ duration, ease = 'ease', response = 320, bounce = 0 }: Options): Curve {
  const key = [duration, ease, response, bounce].join();
  let c = curves.get(key);
  if (c) return c;
  const spring = duration === undefined, left: number[] = [];
  let ms = duration!, css = ease, at: (t: number) => number;
  if (spring) {
    const w = 2 * Math.PI / response, z = 1 - bounce, a = w * z, b = w * Math.sqrt(1 - z * z);
    ms = Math.log(b ? 1000 : 7000) / a;
    at = t => Math.exp(-a * t) * (b ? Math.cos(b * t) + a / b * Math.sin(b * t) : 1 + a * t);
  } else {
    // Кривую автора считает браузер: эффект без элемента ничего не рисует.
    const probe = new Animation(new KeyframeEffect(null, null, { duration: ms, easing: ease, fill: 'both' }));
    at = t => { probe.currentTime = t; return 1 - probe.effect!.getComputedTiming().progress!; };
  }
  for (let i = 0; i <= N; i++) left.push(i < N ? at(ms * i / N) : 0);
  if (spring) css = `linear(${left.map(v => +(1 - v).toFixed(4))})`;
  curves.set(key, c = { ms, css, left, spring });
  return c;
}

/** Поза на момент now: цель плюс всё, что ещё не затухло. */
function pose({ goal, terms }: State, now: number, sum: Vec = []): Vec {
  for (let n = 0; n < goal.length; n++) sum[n] = goal[n]!;
  for (let t = 0; t < terms.length; t++) {
    const { d, at, c } = terms[t]!, i = now > at ? (now - at) / c.ms * N : 0, j = i | 0;
    if (j >= N) continue;
    const left = c.left[j]!, k = left + (c.left[j + 1]! - left) * (i - j);
    for (let n = 0; n < d.length; n++) sum[n]! += d[n]! * k;
  }
  return sum;
}
const text = (prop: string, v: Vec) => prop === 'translate' ? v[0] + 'px ' + v[1] + 'px' : v[0] + units[prop]!;
const scratch: Vec = [0, 0];
const put = (s: State, v: Vec) => s.el.style.setProperty(s.prop, text(s.prop, v));

/** Отдать браузеру: цель уже в стиле, эффект исчезнет сам. */
function fly(s: State, now: number): void {
  live.delete(s);
  const { goal, prop, terms } = s, first = terms[0];
  put(s, goal);
  if (terms.length < 2) {
    // Одно затухание: две точки и готовая кривая, сколько бы оно уже ни шло.
    const c = first?.c, at = first ? first.at : now;
    return launch(s, at > now ? now : at, [text(prop, goal.map((v, i) => v + (first?.d[i] ?? 0))), text(prop, goal)],
      { duration: c?.ms ?? 0, delay: Math.max(0, at - now), easing: c?.css ?? 'linear' });
  }
  const ms = Math.max(...terms.map(t => t.at + t.c.ms - now));
  const path = Array.from({ length: N + 1 }, (_, i) => pose(s, now + ms * i / N).map((v, n) => v - goal[n]!));
  // Если все слагаемые идут вдоль одной прямой, карточке нужен только размах.
  let far = path[0]!, reach = 0;
  for (const p of path) { const r = Math.hypot(...p); if (r > reach) { reach = r; far = p; } }
  const share = path.map(p => reach ? p.reduce((sum, v, i) => sum + v * far[i]!, 0) / (reach * reach) : 0);
  if (path.every((p, i) => p.every((v, n) => Math.abs(v - far[n]! * share[i]!) < 0.01)))
    launch(s, now, [text(prop, goal.map((v, i) => v + far[i]!)), text(prop, goal)],
      { duration: ms, easing: `linear(${share.map(v => +(1 - v).toFixed(4))})` });
  else launch(s, now, path.map(p => text(prop, p.map((v, i) => v + goal[i]!))), { duration: ms });
}
function launch(s: State, now: number, frames: string[], timing: KeyframeAnimationOptions): void {
  const old = s.run, run = s.run = s.el.animate({ [s.prop.startsWith('--') ? s.prop : s.prop.replace(/-(.)/g, (_, c) => c.toUpperCase())]: frames }, { ...timing, fill: 'backwards' });
  s.base = run.startTime = now;
  old?.cancel();
  run.onfinish = () => {
    if (s.run !== run) return;
    if (run.playbackRate < 0) s.el.style.setProperty(s.prop, frames[0]!);
    s.run = undefined; s.terms = [];
    s.own!.done(s, 'finished');
  };
}

function tick(): void {
  const now = clock(), stay = crowded && live.size >= BATCH;
  for (const s of live) if (++s.quiet > 2 && !stay) fly(s, now); else put(s, pose(s, now, scratch));
  if (live.size) frame();
}

class Handle {
  states = new Set<State>();
  resolve!: (r: { status: string }) => void;
  finished = new Promise<{ status: string }>(r => { this.resolve = r; });
  done(s: State, status: string): void {
    this.states.delete(s); s.own = undefined;
    if (status === 'stopped') this.resolve({ status });
    if (!this.states.size) this.resolve({ status });
  }
  each(f: (run: Animation, s: State) => void): void {
    for (const s of [...this.states]) { if (live.has(s)) fly(s, clock()); f(s.run!, s); }
  }
  pause() { this.each(r => r.pause()); }
  play() { this.each(r => r.play()); }
  reverse() { this.each(r => r.reverse()); }
  seek(ms: number) { this.each(r => { r.currentTime = ms; }); }
  finish() { this.each(r => r.finish()); }
  set rate(v: number) { this.each(r => { r.playbackRate = v; }); }
  stop() { this.each((r, s) => { r.commitStyles(); s.run = undefined; r.cancel(); s.terms = []; this.done(s, 'stopped'); }); }
}

export function animate(target: Element | Iterable<Element>, props: Record<string, number | string>, options: Options = {}): Handle {
  const c = curve(options), now = clock(), own = new Handle(), { delay = 0, stagger = 0 } = options;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let n = 0;
  sense(now);
  for (const el of (target as Element).animate ? [target as HTMLElement] : target as Iterable<HTMLElement>) {
    let all = states.get(el);
    if (!all) states.set(el, all = {});
    const at = now + delay + n++ * stagger, goals: Record<string, Vec> = {};
    for (const key in props) {
      const value = props[key]!, [prop, i] = axes[key] ?? [key.replace(/[A-Z]/g, m => '-' + m.toLowerCase()), 0];
      const s = all[prop] ??= { el, prop, terms: [], quiet: 0, base: 0, hit: -1e9, goal: prop === 'translate' ? [0, 0] :
        [parseFloat(getComputedStyle(el).getPropertyValue(prop)) || +(prop === 'scale')] };
      if (prop in units) { (goals[prop] ??= [...s.goal])[i] = value as number; continue; }
      // Цвет, тень, var() и единицы остаются такими, как их написал автор.
      const from = getComputedStyle(el).getPropertyValue(prop);
      const to = CSS.supports(prop, value + '') ? value + '' : value + 'px';
      s.own?.done(s, 'stopped'); s.own = own; own.states.add(s);
      el.style.setProperty(prop, to);
      launch(s, now, [from, to], { duration: still ? 0 : c.ms, delay: at - now, easing: c.css });
    }
    for (const prop in goals) {
      const s = all[prop]!, goal = goals[prop]!, stream = live.has(s) || now - s.hit < 40 || crowded;
      s.hit = now;
      // После паузы или перемотки время движения принадлежит эффекту, а не странице.
      const local = s.run ? s.base + Number(s.run.currentTime) : now;
      const was = pose(s, local), shift = (from: Vec) => from.map((v, i) => v - goal[i]!);
      s.terms = still ? [] : c.spring
        ? [...s.terms.filter(t => local - t.at < t.c.ms).map(t => ({ ...t, at: t.at + now - local })), { d: shift(s.goal), at, c }]
        : [{ d: shift(was), at, c }];
      s.goal = goal; s.quiet = 0;
      s.own?.done(s, 'stopped'); s.own = own; own.states.add(s);
      if (stream && !still && at <= now) {
        const run = s.run; s.run = undefined;
        put(s, was); run?.cancel();
        if (!live.size) frame();
        live.add(s);
      } else fly(s, now);
    }
  }
  if (!own.states.size) own.resolve({ status: 'finished' });
  return own;
}
