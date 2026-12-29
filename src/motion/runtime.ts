import { tryParseUnit } from '../value/units.js';
import { attemptAll, rethrow } from './attempt-all.js';
import { frame, type FrameLoop } from '../frame/index.js';
import { FINISHED, STOPPED, MAX_CHANNELS, failMotion, number, properties, timing, authoredTiming, isVariable, type PropertyInput, type Timing } from './model.js';
import { TRANSFORMS, isTransform, format, point, program, sample, transform, zeroVelocity, nativeEase, materialize, type Point, type Program, type Segment } from './program.js';
import type { MotionOptions, MotionProperties, MotionResult, MotionScalar, MotionTarget, Playback, PlaybackState } from './types.js';

export interface RuntimeHost {
  readonly frame: FrameLoop;
  now(): number;
  reduced(): boolean;
  styles(element: Element): CSSStyleDeclaration;
  supports(easing: string): boolean;
}
// Один браузерный ответ: повторный native-start не разбирает ту же CSS-кривую.
let cachedSupport: [typeof CSS, typeof CSS.supports, string, boolean] | undefined;
function supports(easing: string): boolean {
  const host = globalThis.CSS;
  if (!host) return false;
  // У сгенерированных пружин одна грамматика CSS при любой длине кривой.
  if (easing.startsWith('linear(')) easing = 'linear(0,1)';
  const check = host.supports;
  if (cachedSupport?.[0] === host && cachedSupport[1] === check && cachedSupport[2] === easing) return cachedSupport[3];
  const result: boolean = Reflect.apply(check, host, ['animation-timing-function', easing]);
  cachedSupport = [host, check, easing, result];
  return result;
}
const defaultHost: RuntimeHost = {
  frame,
  now: () => globalThis.performance?.now() ?? Date.now(),
  reduced: () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  styles: element => typeof getComputedStyle === 'function' && 'ownerDocument' in element ? getComputedStyle(element) : (element as HTMLElement).style,
  supports,
};
export function targets(input: MotionTarget, root?: ParentNode): Element[] {
  const selected = typeof input === 'string'
    ? (root ?? globalThis.document)?.querySelectorAll(input)
    : input;
  if (!selected || typeof selected !== 'object') failMotion('Нужен элемент или список');
  let nodes: Element[];
  if ('style' in selected) nodes = [selected as Element];
  else {
    const result = new Set<Element>();
    if (Symbol.iterator in selected) {
      let count = 0;
      for (const item of selected as Iterable<Element>) {
        if (count++ === MAX_CHANNELS) failMotion('Лимит элементов');
        result.add(item);
      }
    } else {
      const list = selected as ArrayLike<Element>, length = list.length;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_CHANNELS) failMotion('Неверный список');
      for (let i = 0; i < length; i++) result.add(list[i]!);
    }
    nodes = [...result];
  }
  for (const element of nodes) {
    const style = (element as HTMLElement)?.style;
    if (typeof style?.getPropertyValue !== 'function' || typeof style.setProperty !== 'function')
      failMotion('Нужен элемент с CSS style');
  }
  return nodes;
}
function initialTransforms(style: CSSStyleDeclaration): Record<string, number> {
  const values = { ...TRANSFORMS };
  const text = style.getPropertyValue('transform');
  if (!text || text === 'none') return values;
  if (globalThis.DOMMatrixReadOnly) {
    const matrix = new DOMMatrixReadOnly(text);
    if (!matrix.is2D) failMotion('Нужен 2D transform');
    const { a, b, c, d, e, f } = matrix;
    const sx = Math.hypot(a, b), determinant = a * d - b * c;
    if (sx > 0 && determinant === 0 && (c !== 0 || d !== 0)) failMotion('transform вырожден');
    values.x = e; values.y = f;
    values.scaleX = sx;
    values.scaleY = sx ? determinant / sx : Math.hypot(c, d);
    values.rotate = Math.atan2(sx ? b : -c, sx ? a : d) * 180 / Math.PI;
    values.skewX = determinant ? Math.atan((a * c + b * d) / determinant) * 180 / Math.PI : 0;
    return values;
  }
  // Headless style-hosts поддерживают ту же каноническую форму, которую пишет Motion.
  const rest = text.replace(/(translate[XY]?|rotate|(?:skew|scale)[XY]?)\(([^)]+)\)/g, (_match, name: string, arguments_: string) => {
    const args = arguments_.trim().split(/[,\s]+/).map(Number.parseFloat);
    if (!args.every(Number.isFinite)) failMotion('transform не поддержан');
    const a = args[0]!;
    if (name === 'translate') { values.x = a; values.y = args[1] ?? 0; }
    else if (name === 'scale' || name === 'skew') {
      values[name + 'X'] = a;
      values[name + 'Y'] = args[1] ?? (name === 'scale' ? a : 0);
    } else values[name === 'translateX' ? 'x' : name === 'translateY' ? 'y' : name] = a;
    return '';
  });
  if (rest.trim()) failMotion('transform не поддержан');
  return values;
}

export type ControlOperation = (surface: Surface, selected: readonly Track[]) => void;
type ControlAction = 'pause' | 'play' | 'seek' | 'stop' | 'finish' | ControlOperation;

// A prepared binding is the same object that will become the live track.
export interface Draft { _group: Surface; readonly _program: Program; readonly _reduced: boolean }
interface Track extends Draft {
  _unit: string;
  _value: number[];
  _velocity: number[];
  _owner: Run | undefined;
  _elapsed: number;
  _stamp: number;
  _phase: object;
  _origin: number;
  _rate: number;
  _paused: boolean;
  _retargets: number;
}

function coordinates(track: Track, at: 0 | 1 | 2): readonly number[] {
  return at === 0 ? track._value : at === 1 ? track._program._segments[0]!._from : track._program._segments[0]!._to;
}

function moving(track: Track): boolean { return !track._paused && track._rate !== 0; }

export class Run implements Playback {
  readonly _groups: Set<Surface> = new Set();
  *_tracks(): IterableIterator<Track> {
    for (const group of this._groups) for (const track of group._tracks)
      if (track._owner === this) yield track;
  }
  private _status: PlaybackState = 'running';
  private _natural = true;
  declare _capture?: (track: Track) => void;
  _notifications = 0;
  private _failure: { _error: unknown } | undefined;
  private _cleaning = false;
  private _resolve!: (value: MotionResult) => void;
  private _reject!: (error: unknown) => void;
  readonly finished: Promise<MotionResult>;
  constructor(public duration: number) {
    this.finished = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
    // Ошибка доступна через original promise; отсутствие await не оставляет unhandled rejection.
    void this.finished.catch(() => {});
  }
  get state(): PlaybackState {
    if (this._status === 'running') {
      for (const track of this._tracks()) if (!track._paused) return 'running';
      if (this._groups.size) return 'paused';
    }
    return this._status;
  }
  _fault(error: unknown): void {
    if (this._failure) return;
    this._failure = { _error: error }; this._status = 'failed';
  }
  _error(error: unknown): void {
    this._fault(error);
    if (this._cleaning) return;
    this._cleaning = true;
    try {
      // Each control owns its failure cleanup. A second failure would
      // revoke a successor accepted during host cancellation.
      attemptAll(this._groups, group => group._control('stop', 0, this));
    } finally { this._cleaning = false; this._complete(); }
  }
  _complete(): void {
    if (this._groups.size || this._notifications) return;
    if (this._failure) this._reject(this._failure._error);
    else {
      const result = this._natural ? FINISHED : STOPPED;
      this._status = result.status; this._resolve(result);
    }
  }
  _own(track: Track, reduced = false): void {
    if (!reduced) this.duration = Math.max(this.duration, track._program._duration);
    // Новый вызов получает управление, сохраняя уже исполняемую траекторию.
    // Старый компонент не может остановить движение, принятое его преемником.
    const previous = track._owner;
    this._groups.add(track._group); track._owner = this;
    previous?._settle(track, false);
  }
  _settle(track: Track, natural: boolean, failure?: { _error: unknown }): void {
    this._capture?.(track);
    const group = track._group;
    if (!group._tracks.some(current => current._owner === this)) this._groups.delete(group);
    this._natural &&= natural;
    if (failure) this._error(failure._error);
    this._complete();
  }
  _apply(action: ControlAction, time = 0): void {
    if (this._status !== 'running') return;
    const engine = this._groups.values().next().value?._engine;
    if (!engine) return;
    if (engine._operations) { engine._after(() => this._apply(action, time)); return; }
    let failures: unknown[];
    engine._operations++;
    try {
      // Один момент на всю команду, даже если предыдущая запись заняла кадр.
      let now: number | undefined;
      // JS фиксирует фазу до того, как pause/stop снимет её нативный источник.
      const phase = {};
      const apply = (group: Surface): void => { now = group._control(action, time, this, undefined, now, phase); };
      let native: Surface[] | undefined;
      failures = attemptAll(this._groups, group => {
        if (group._native && this._groups.size > 1) (native ??= []).push(group);
        else apply(group);
      });
      if (native) attemptAll(native, apply, failures);
    } finally { engine._operations--; }
    try { engine._flush(); } catch (error) { failures.push(error); }
    rethrow(failures, 'Ошибки управления');
  }
  pause(): void { this._apply('pause'); }
  play(): void { this._apply('play'); }
  seek(milliseconds: number): void {
    if (this._status === 'running') this._apply('seek', number(milliseconds, 'seek', 0));
  }
  stop(): void { this._apply('stop'); }
  finish(): void { this._apply('finish'); }
}

// Образец живёт один вызов. Даже первая цель получает независимый эффект.
type NativeBatch = Record<string, {
  _view: Window;
  _program: Program | undefined;
  _base: string | undefined;
  _frames: [Keyframe, Keyframe];
  _options: KeyframeEffectOptions;
  _template?: KeyframeEffect;
}>;

function same(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
}

type Origin = Point & { readonly _velocity: readonly number[] };

function sameOrigin(segment: Segment, current: Origin): boolean {
  return segment._unit === current._unit && same(segment._from, current._coordinates) &&
    same(segment._velocity, current._velocity);
}

const nativeProperties = ['transform', 'opacity'];

class Surface {
  _tracks: readonly Track[] = [];
  _track(key: string): Track | undefined {
    for (const track of this._tracks) if (track._program._key === key) return track;
  }
  private _transforms: Record<string, number> | undefined;
  private _nextTransforms: Record<string, number> | undefined;
  _busy = false;
  _native: Animation | undefined;
  private _interruptedAtStart = false;
  private _promoteAfterPaint = false;
  private _written: string | undefined;
  private _token: Promise<Animation> | undefined;
  constructor(readonly _engine: Runtime, readonly _element: Element, readonly _key: string) {}
  _lock(busy: boolean): void {
    if (this._busy === busy) return;
    this._busy = busy;
    this._engine._operations += busy ? 1 : -1;
  }
  private _inline(): string { return (this._element as HTMLElement).style.getPropertyValue(this._key); }
  _refresh(): void {
    if (this._key === 'transform' && !this._tracks.length && (!this._transforms || this._written !== this._inline())) {
      this._transforms = initialTransforms(this._engine._host.styles(this._element));
      this._nextTransforms = { ...this._transforms };
    }
  }
  _read(key: string): Origin {
    const track = this._track(key);
    if (track) return { _coordinates: [...track._value], _unit: track._unit, _velocity: [...track._velocity] };
    if (this._transforms) return { _coordinates: [this._transforms[key]!], _unit: '', _velocity: zeroVelocity };
    const text = this._engine._host.styles(this._element).getPropertyValue(key);
    return { ...point(key, key === 'opacity' ? text === '' ? 1 : Number(text) : text || 0), _velocity: zeroVelocity };
  }
  // Native currentTime уже находится на исходной шкале Program.
  _position(track: Track, now: number, local: CSSNumberish | null | undefined): number {
    if (track._paused || !this._native && track._rate === 0) return track._elapsed;
    if (!this._native && this._engine._host === defaultHost) local = this._engine._phaseTime(track);
    const time = typeof local === 'number' && Number.isFinite(local) ? local : this._native ? track._elapsed
      : track._elapsed + Math.max(0, now - track._stamp) * track._rate;
    return Math.min(track._program._duration, Math.max(0, time));
  }
  _sync(now?: number, overwrite?: (track: Track) => boolean): number {
    if (this._busy) failMotion('Повторный вход');
    this._lock(true);
    try {
      now ??= number(this._engine._host.now(), 'clock');
      const local = this._native?.currentTime;
      for (const track of this._tracks) {
        if (overwrite && !overwrite(track)) continue;
        if (!overwrite) track._elapsed = this._position(track, now, local);
        track._stamp = Math.max(track._stamp, now);
        if (!overwrite) this._sample(track);
      }
      return now;
    } finally { this._lock(false); }
  }
  _sample(track: Track): void {
    track._unit = sample(track._program, track._elapsed, track._value, track._velocity,
      track._paused ? 0 : this._native?.playbackRate ?? track._rate, track._retargets > 1);
  }
  _ended(track: Track): boolean {
    return track._rate < 0 ? track._elapsed <= 0 : track._elapsed >= track._program._duration;
  }
  private _text(at: 0 | 1 | 2 = 0): string {
    const state = this._nextTransforms;
    if (state) {
      // У пары нативных кадров должен совпадать состав transform даже на нулевом угле.
      let translation = true;
      for (const track of this._tracks) {
        const key = track._program._key;
        state[key] = coordinates(track, at)[0]!;
        translation &&= key === 'x' || key === 'y';
      }
      const plain = !state.rotate && !state.skewX && !state.skewY && state.scaleX === 1 && state.scaleY === 1;
      if (!at && plain && !state.x && !state.y) return 'none';
      return transform(state, plain && (!at || translation));
    }
    const track = this._tracks[0]!;
    return format(this._key, coordinates(track, at), track._unit);
  }
  _render(): void {
    if (this._busy) failMotion('Повторный вход');
    if (!this._tracks.length) return;
    this._lock(true);
    try {
      const text = this._text();
      (this._element as HTMLElement).style.setProperty(this._key, text);
      this._written = text;
      if (this._nextTransforms) {
        // Смена буферов утверждает только реально записанную позу.
        const previous = this._transforms;
        this._transforms = this._nextTransforms;
        this._nextTransforms = previous;
      }
    } catch (error) {
      // Браузер мог сократить синтаксис предыдущей записи, не меняя её оборотов.
      if (this._transforms && this._written) try {
        const style = this._element.ownerDocument?.createElement('div').style;
        if (style) {
          style.transform = this._written;
          const inline = style.transform;
          if (inline && inline === this._inline()) this._written = inline;
        }
      } catch { /* Исходная ошибка записи важнее сверки. */ }
      throw error;
    } finally { this._lock(false); }
  }
  _detach(retarget?: boolean): void {
    const previous = this._native;
    if (!previous) return;
    // Повторная смена цели может отменять каждый новый эффект до первого шага.
    // Доводим такое движение в общем цикле, пока работают его каналы.
    if (retarget && this._tracks[0]!._elapsed === 0) this._interruptedAtStart = true;
    this._native = this._token = undefined;
    try { this._render(); }
    catch (error) {
      try { previous.cancel(); } catch { /* ошибка CSS-записи остаётся причиной */ }
      throw error;
    }
    previous.cancel();
  }
  _attach(track: Track): void {
    const previous = this._track(track._program._key);
    this._tracks = previous ? this._tracks.map(current => current === previous ? track : current) : this._tracks.concat(track);
    if (previous) this._end(previous, false);
  }
  _end(track: Track, natural: boolean, failure?: { _error: unknown }): void {
    const owner = track._owner;
    if (!owner) return;
    track._owner = undefined;
    if (this._tracks.includes(track)) this._tracks = this._tracks.filter(current => current !== track);
    if (this._nextTransforms) {
      // У неактивного канала обе формы хранят последнее принятое значение.
      const key = track._program._key;
      this._nextTransforms[key] = this._transforms![key]!;
    }
    if (this._tracks.length === 0) {
      this._interruptedAtStart = false;
      try { this._engine._idle(this); } catch (error) { failure ??= { _error: error }; }
    }
    owner._settle(track, natural, failure);
  }
  private _owned(): [Track, Run | undefined][] { return this._tracks.map(track => [track, track._owner]); }
  _fail(error: unknown): void {
    // Снимок полномочий делается до host.cancel: callback может принять successor.
    const owned = this._owned();
    for (const [, owner] of owned) owner?._fault(error);
    const native = this._native; this._native = this._token = undefined;
    try { native?.cancel(); } catch { /* исходное исключение остаётся причиной */ }
    for (const [track, owner] of owned) {
      if (owner && track._owner === owner) this._end(track, false, { _error: error });
    }
  }
  _reconcile(batch?: NativeBatch, paintedSince?: number): void {
    this._promoteAfterPaint = false;
    try {
      const active = this._tracks;
      if (this._native || !active.some(moving)) { this._engine._idle(this); return; }
      // После явной фазы сосед может ещё не нарисовать свой кадр. До этого его время не сравниваем.
      this._promoteAfterPaint = paintedSince !== undefined && active.some(track => track._stamp < paintedSince);
      const first = active[0]!, seg = first._program._segments[0]!;
      const _nativeEase = !this._promoteAfterPaint && !this._interruptedAtStart && first._retargets <= 1 && nativeProperties.includes(this._key)
        ? nativeEase(first._program) : undefined;
      const canNative = first._rate > 0 && _nativeEase !== undefined && typeof this._element.animate === 'function' &&
        active.every(track => !track._paused && track._retargets <= 1 && (track === first || track._rate === first._rate && nativeEase(track._program) === _nativeEase &&
          track._program._duration === first._program._duration && track._program._segments[0]!._at === seg._at && track._elapsed === first._elapsed && track._stamp === first._stamp));
      if (!canNative) { this._engine._wake(this); return; }
      this._lock(true);
      if (!this._engine._host.supports(_nativeEase)) {
        this._lock(false);
        this._engine._wake(this); return;
      }
      const element = this._element, key = this._key;
      const view = element.ownerDocument?.defaultView;
      const reusable = batch && view?.KeyframeEffect && view.Animation && element.animate === view.Element.prototype.animate;
      const last = reusable ? batch[key] : undefined;
      const delay = seg._at, duration = seg._end - delay;
      // Один план движения по x может встречаться у элементов с разными y.
      // Сверяем позу до нормализации CSS браузером. Для stagger сравниваем сами кадры.
      const plan = active.length === 1 ? first._program : undefined;
      const shared = plan && last?._program === plan && last._base === this._written;
      const from = shared ? last._frames[0][key] : this._text(1);
      const to = shared ? last._frames[1][key] : this._text(2);
      if (view && last && last._view === view && last._options.easing === _nativeEase &&
        last._frames[0][key] === from && last._frames[1][key] === to) {
        const copy = new view.KeyframeEffect(last._template ??= new view.KeyframeEffect(null, last._frames, last._options));
        if (last._options.delay !== delay || last._options.duration !== duration) copy.updateTiming({ delay, duration });
        copy.target = element;
        this._native = new view.Animation(copy);
        this._native.play();
      } else {
        const frames: [Keyframe, Keyframe] = [{ [key]: from }, { [key]: to }];
        const options = { duration, delay, easing: _nativeEase, fill: 'both' } as const;
        if (reusable) batch[key] = { _view: view, _program: plan, _base: this._written, _frames: frames, _options: options };
        this._native = element.animate(frames, options);
      }
      const effect = this._native;
      this._written = this._inline();
      this._watch();
      // Новый effect ещё не передан потребителю; сначала скорость, затем точная поза.
      if (first._rate !== 1) effect.playbackRate = first._rate;
      const start = effect.timeline?.currentTime;
      if (typeof start === 'number') effect.startTime = start - first._elapsed / first._rate;
      else if (first._elapsed !== 0) effect.currentTime = first._elapsed;
      this._lock(false);
      this._engine._idle(this);
    } catch (error) { this._lock(false); this._fail(error); throw error; }
  }
  _watch(): void {
    const effect = this._native!, token = this._token = effect.finished;
    if (typeof token?.then !== 'function') failMotion('Нет Animation.finished');
    const settle = (natural: boolean, error?: unknown): void => {
      if (this._token !== token || this._native !== effect) return;
      if (!natural && (error as { name?: string })?.name !== 'AbortError') { this._fail(error); return; }
      const completed = this._owned();
      if (!natural) this._native = this._token = undefined;
      try {
        for (const [track] of completed) {
          if (natural) track._elapsed = track._program._duration;
          this._sample(track);
        }
        if (natural) this._detach();
        else if (this._written === this._inline()) this._render();
        for (const [track, owner] of completed) if (track._owner === owner) this._end(track, natural);
      } catch (error) { this._fail(error); }
    };
    void token.then(() => settle(true), error => settle(false, error));
  }
  _control(action: ControlAction, time: number, owner?: Run, selected: readonly Track[] = this._tracks, now?: number, phase: object = {}): number | undefined {
    let paintedSince: number | undefined;
    try {
      const effect = this._native;
      const owns = (track: Track): boolean => owner ? track._owner === owner : !!track._owner;
      if (effect && action === 'seek' && !this._busy && selected === this._tracks && selected.every(owns)) {
        this._lock(true);
        try {
          const first = selected[0]!;
          if (time < first._program._duration &&
              effect.playState === 'running' && effect.finished === this._token && effect.playbackRate === first._rate) {
            for (const track of selected) { track._origin = track._elapsed = time; track._phase = phase; }
            if (effect.pending) effect.playbackRate = first._rate;
            effect.currentTime = time;
            return now;
          }
        } finally { this._lock(false); }
      }
      if (!selected.some(owns)) return now;
      if (this._busy) {
        this._engine._after(() => this._control(action, time, owner, selected, undefined, phase));
        return now;
      }
      // Явная фаза JS заменяет только выбранные часы, не материализуя соседей.
      const overwrite = !effect && (action === 'seek' || action === 'finish');
      now = this._sync(now, overwrite ? owns : undefined);
      if (overwrite) paintedSince = now;
      if (!selected.some(owns)) return now;
      // После перехвата одна команда может продолжить несколько разных позиций.
      for (const track of selected) if (owns(track)) {
        track._phase = phase; track._origin = action === 'seek' ? time : track._elapsed;
      }
      if (typeof action === 'function') {
        action(this, selected.filter(owns));
      } else {
        const terminalNative = this._native && action === 'finish';
        if (!terminalNative) this._detach();
        for (const track of selected) {
          if (!owns(track)) continue;
          if (action === 'pause') track._paused = true;
          else if (action === 'play') track._paused = false;
          else if (action === 'seek') track._elapsed = Math.min(time, track._program._duration);
          else if (action === 'finish') track._elapsed = track._program._duration;
          this._sample(track);
        }
        if (terminalNative) this._detach();
        else this._render();
        for (const track of selected) {
          if (!owns(track)) continue;
          if (action === 'stop') this._end(track, false);
          else if (action === 'finish' || action === 'seek' && this._ended(track)) this._end(track, true);
        }
      }
    } catch (error) { this._fail(error); throw error; }
    this._reconcile(undefined, paintedSince);
    this._engine._flush();
    return now;
  }
  _paint(now?: number): number | undefined {
    if (this._native || this._tracks.length === 0) return now;
    try {
      // The JS pose used for a takeover is the pose actually written below.
      now = this._sync(now);
      this._render();
      for (const track of this._tracks) if (moving(track) && this._ended(track)) this._end(track, true);
      if (!this._promoteAfterPaint && !this._tracks.some(moving)) this._engine._idle(this);
    } catch (error) { this._fail(error); return now; }
    if (this._promoteAfterPaint) try { this._reconcile(); }
    catch { /* Reconcile уже отклонил своих владельцев; остальные поверхности продолжают кадр. */ }
    return now;
  }
}

export class Runtime {
  private readonly _surfaces = new WeakMap<Element, Record<string, Surface>>();
  private readonly _active = new Set<Surface>();
  private _offRender: (() => void) | undefined;
  private _pending: Array<() => void> = [];
  private _draining = false;
  _operations = 0;
  private _subscribing = false;
  constructor(readonly _host: RuntimeHost = defaultHost) {}
  _phaseTime(track: Track): CSSNumberish | null | undefined {
    const groups = this._surfaces.get(track._group._element)!;
    for (const key of nativeProperties) {
      const source = groups[key];
      if (source?._native) for (const other of source._tracks)
        if (other._owner === track._owner && other._phase === track._phase &&
            other._origin === track._origin && other._rate === track._rate) return source._native.currentTime;
    }
  }
  _notify(element: Element, key: string, action: () => void): void {
    const owner = this._surfaces.get(element)?.[key]?._track(key)?._owner;
    if (owner) owner._notifications++;
    this._after(() => {
      try { action(); }
      catch (error) { owner?._error(error); throw error; }
      finally { if (owner) { owner._notifications--; owner._complete(); } }
    });
  }
  _after(action: () => void): void {
    if (this._pending.push(action) === 1) queueMicrotask(() => this._flush());
  }
  _flush(): void {
    if (this._pending.length === 0 || this._draining || this._operations) return;
    this._draining = true;
    const failures: unknown[] = [];
    try {
      attemptAll(this._pending, action => action(), failures);
    } finally { this._pending.length = 0; this._draining = false; }
    rethrow(failures, 'Ошибки команд');
  }
  _wake(surface: Surface): void {
    this._active.add(surface);
    if (this._offRender || this._subscribing) return;
    this._subscribing = true;
    const teardown = (): void => {
      this._offRender = undefined;
      for (const current of [...this._active]) current._control('stop', 0);
    };
    try {
      this._offRender = this._host.frame.render(() => {
        let now: number | undefined;
        for (const surface of [...this._active]) now = surface._paint(now);
        this._flush();
      }, { onTeardown: teardown });
      if (this._active.size === 0) this._idle(surface);
    } catch (error) {
      this._offRender = undefined;
      // Инициатора очищает _reconcile; общий отказ касается и других подписчиков.
      for (const current of [...this._active]) if (current !== surface) current._fail(error);
      throw error;
    } finally { this._subscribing = false; }
  }
  _idle(surface: Surface): void {
    this._active.delete(surface);
    const groups = this._surfaces.get(surface._element);
    if (surface._tracks.length === 0 && surface._key !== 'transform' && groups?.[surface._key] === surface)
      delete groups[surface._key];
    if (this._active.size !== 0) return;
    const render = this._offRender;
    this._offRender = undefined;
    render?.();
  }
  private _surface(element: Element, key: string, prepared?: Surface): Surface {
    let groups = this._surfaces.get(element);
    if (!groups) { groups = Object.create(null) as Record<string, Surface>; this._surfaces.set(element, groups); }
    const name = isTransform(key) ? 'transform' : key;
    return groups[name] ??= prepared ?? new Surface(this, element, name);
  }
  private _resolveValue(element: Element, key: string, value: MotionScalar): MotionScalar {
    if (!isVariable(value)) return value;
    let text = value;
    // Ограничение глубины останавливает цикл и допускает повтор имени в fallback.
    for (let i = 0; i < 16; i++) {
      const variable = tryParseUnit(text);
      if (variable?.kind !== 'var') break;
      text = this._host.styles(element).getPropertyValue(variable.name).trim() || variable.fallback || '';
      if (!text) break;
      if (!isVariable(text)) return text;
    }
    failMotion(`${key}: CSS var не найдена или зациклена (${value})`);
  }
  _draft(input: MotionTarget, props: readonly PropertyInput[], clock: Timing, offset = 0,
    origin?: (element: Element, key: string) => Point | undefined, terminal?: boolean): Draft[] {
    const elements = targets(input);
    if (elements.length * props.reduce((sum, p) => sum + p._values.length, 0) > MAX_CHANNELS) failMotion('Лимит значений');
    const reduced = clock._reduced || (terminal ?? this._host.reduced());
    let author: Timing | undefined;
    const result: Draft[] = [], synced = new Set<Surface>();
    let now: number | undefined;
    try {
      for (let i = 0; i < elements.length; i++) {
        const element = elements[i]!;
        for (let j = 0; j < props.length; j++) {
          const property = props[j]!;
          const group = this._surface(element, property._key);
          if (!synced.has(group)) {
            group._refresh(); synced.add(group);
            if (group._busy) failMotion('Повторный вход');
            if (group._native) now = group._sync(now);
          }
          // Первая цель даёт образец на свойство. У неявного старта сверяем и позу, и скорость.
          let spec = i && property._literal && !clock._stagger ? result[j]!._program : undefined;
          if (!spec || !property._authored) {
            const values = property._literal ? property._values : property._values.map(v => this._resolveValue(element, property._key, v));
            const explicit = property._authored ? point(property._key, values[0]!) : origin?.(element, property._key);
            const current = explicit ? { ...explicit, _velocity: zeroVelocity } : group._read(property._key);
            if (!spec || !sameOrigin(spec._segments[0]!, current)) {
              const timing = property._authored ? author ??= authoredTiming(clock) : clock;
              spec = program(property._key, current, values, property._authored, timing, current._velocity, offset + i * clock._stagger);
            }
          }
          result.push({ _group: group, _program: spec, _reduced: reduced });
        }
      }
    } finally {
      // План хранит значения; пустая CSS-поверхность не нужна между стадиями.
      for (const group of synced) if (group._tracks.length === 0) this._idle(group);
    }
    return result;
  }
  _execute(drafts: readonly Draft[], total?: number, liveInput = false): Playback {
    const run = new Run(total ?? 0);
    const touched = new Set<Surface>();
    const phase = {};
    let now: number | undefined;
    try {
      for (const draft of drafts) {
        now ??= number(this._host.now(), 'clock');
        const group = this._surface(draft._group._element, draft._program._key, draft._group);
        group._refresh();
        const existing = group._track(draft._program._key);
        if (!draft._reduced && existing && !existing._reduced && draft._program._identity && existing._program._identity &&
            same(draft._program._identity, existing._program._identity)) { run._own(existing); continue; }
        // A single reversal can run to completion in CSS. Repeated input usually replaces
        // the curve after one frame. Keep the validated duration, sample only the pose
        // that will be painted. Never change a shared Program or a prepared sequence.
        const retargets = liveInput && existing && existing._program._identity && draft._program._identity &&
          draft._program._segments[0]!._timing._spring ? existing._retargets + 1 : 0;
        if (!draft._reduced && retargets <= 1) for (const segment of draft._program._segments) materialize(segment);
        if (!touched.has(group)) {
          if (group._busy) failMotion('Повторный вход');
          if (group._native) { group._sync(now); group._detach(true); }
          touched.add(group);
        }
        const first = draft._program._segments[0]!._from;
        const track = draft as Track;
        track._retargets = retargets;
        track._group = group; track._value = first.slice(); track._velocity = first.slice();
        track._owner = undefined; track._elapsed = draft._reduced ? draft._program._duration : 0;
        track._rate = 1; track._paused = false; track._stamp = now; track._phase = phase; track._origin = 0;
        group._sample(track);
        run._own(track, draft._reduced); group._attach(track);
      }
      const batch = this._host === defaultHost && touched.size > 1 ? Object.create(null) as NativeBatch : undefined;
      for (const group of touched) {
        // A live takeover starts on the last displayed pose. Write only the next frame.
        if (!group._tracks.every(t => t._retargets > 1 && !t._reduced && t._elapsed < t._program._duration)) group._render();
        for (const track of group._tracks) if (track._elapsed >= track._program._duration) group._end(track, true);
        group._reconcile(batch);
      }
      run._complete();
    } catch (error) { run._error(error); throw error; }
    this._flush(); return run;
  }
  animate(target: MotionTarget, props: MotionProperties, options?: MotionOptions): Playback {
    const input = properties(props);
    const clock = timing(options);
    return this._execute(this._draft(target, input, clock), 0, true);
  }
}

export const runtime: Runtime = /* @__PURE__ */ new Runtime();
export function animate(target: MotionTarget, props: MotionProperties, options?: MotionOptions): Playback {
  return runtime.animate(target, props, options);
}
