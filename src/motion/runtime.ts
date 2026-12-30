import { tryParseUnit } from '../value/units.js';
import { attemptAll, rethrow } from './attempt-all.js';
import { frame, type FrameLoop } from '../frame/index.js';
import { FINISHED, STOPPED, MAX_CHANNELS, failMotion, number, properties, timing, authoredTiming, isVariable, type PropertyInput, type Timing } from './model.js';
import { TRANSFORMS, isTransform, format, point, program, sample, themeColor, transform, translation, zeroVelocity, nativeEase, turn, type Point, type Program, type Segment, type Flight } from './program.js';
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
// Объект живой: matches обновляется и после смены настройки в открытой вкладке.
let preference: MediaQueryList | undefined;
const defaultHost: RuntimeHost = {
  frame,
  now: () => globalThis.performance?.now() ?? Date.now(),
  reduced: () => !!(preference ??= globalThis.matchMedia?.('(prefers-reduced-motion: reduce)'))?.matches,
  styles: element => typeof getComputedStyle === 'function' && 'ownerDocument' in element ? getComputedStyle(element) : (element as HTMLElement).style,
  supports,
};
export function targets(input: MotionTarget, root?: ParentNode): Element[] {
  const selected = typeof input === 'string'
    ? (root ?? globalThis.document)?.querySelectorAll(input)
    : input;
  if (!selected || typeof selected !== 'object') failMotion('Нужен элемент с CSS style');
  let nodes: Element[];
  if ('style' in selected) nodes = [selected as Element];
  else {
    const result = new Set<Element>();
    if (Symbol.iterator in selected) {
      let count = 0;
      for (const item of selected as Iterable<Element>) {
        if (count++ === MAX_CHANNELS) failMotion('Неверная длина списка');
        result.add(item);
      }
    } else {
      const list = selected as ArrayLike<Element>, length = list.length;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_CHANNELS) failMotion('Неверная длина списка');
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
    if (!matrix.is2D) failMotion('transform: только 2D');
    const { a, b, c, d, e, f } = matrix;
    const sx = Math.hypot(a, b), determinant = a * d - b * c;
    if (sx > 0 && determinant === 0 && (c || d)) failMotion('transform вырожден');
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

// The first track may update a wholly owned effect in place. True keeps that effect.
export type ControlOperation = (track: Track, effect?: Animation) => boolean;
type ControlAction = 'pause' | 'play' | 'seek' | 'stop' | 'finish' | ControlOperation;

// A prepared binding is the same object that will become the live track.
export interface Draft { _group: Surface; readonly _program: Program; readonly _reduced: boolean }
interface Track extends Draft {
  _segment: Segment;
  _p: number;
  _dp: number;
  _value: number[];
  _velocity: number[];
  _owner: Run | undefined;
  _elapsed: number;
  _stamp: number;
  _phase: { _frame?: number };
  _origin: number;
  _rate: number;
  _paused: boolean;
  _live: boolean;
  _flight?: Flight;
  /** Короткая ось остаётся перематываемой на общей шкале transform. */
  _duration: number;
}

function coordinates(track: Track, at: 0 | 1 | 2): readonly number[] {
  return at === 0 ? track._value : at === 1 ? track._program._segments[0]!._from : track._program._segments[0]!._to;
}

function moving(track: Track): boolean { return !track._paused && track._rate !== 0; }
function ended(track: Track): boolean {
  return track._rate < 0 ? track._elapsed <= 0 : track._elapsed >= track._duration;
}
function done(track: Track): boolean { return moving(track) && ended(track); }

export class Run implements Playback {
  readonly _groups: Set<Surface> = new Set();
  // null: the last source left the run. undefined: no native source to look up.
  declare _clock?: Track | null;
  _source(): Track | undefined {
    const clock = this._clock;
    if (clock === undefined || clock?._group._token) return clock;
    // A partial takeover can retire the shared effect without ending its other axis.
    for (const track of this._tracks()) if (track._group._token) return this._clock = track;
    this._clock = undefined;
  }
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
  declare private _finished?: Promise<MotionResult>;
  declare private _resolve?: (value: MotionResult) => void;
  declare private _reject?: (error: unknown) => void;
  constructor(public duration: number) {}
  // При слежении за указателем большинство целей сменятся без единого await.
  get finished(): Promise<MotionResult> {
    if (!this._finished) {
      this._finished = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
      void this._finished.catch(() => {});
      this._complete();
    }
    return this._finished;
  }
  get state(): PlaybackState {
    if (this._status !== 'running' || !this._groups.size) return this._status;
    for (const track of this._tracks()) if (!track._paused) return 'running';
    return 'paused';
  }
  _fault(error: unknown): void {
    this._failure ??= { _error: error }; this._status = 'failed';
  }
  _error(error: unknown): void {
    this._fault(error);
    if (this._cleaning) return;
    this._cleaning = true;
    // Каждая команда сама снимает свои каналы даже при отказе host.
    attemptAll(this._groups, group => group._control('stop', 0, this));
    this._cleaning = false;
    this._complete();
  }
  _complete(): void {
    if (this._groups.size || this._notifications) return;
    if (this._failure) this._reject?.(this._failure._error);
    else {
      const result = this._natural ? FINISHED : STOPPED;
      this._status = result.status; this._resolve?.(result);
    }
  }
  _own(track: Track, reduced = false): void {
    if (!reduced) this.duration = Math.max(this.duration, track._duration);
    // Новый вызов получает управление, сохраняя уже исполняемую траекторию.
    // Старый компонент не может остановить движение, принятое его преемником.
    const previous = track._owner;
    this._groups.add(track._group); track._owner = this;
    if (track._group._token) this._clock = track;
    previous?._settle(track, false);
  }
  _settle(track: Track, natural: boolean, failure?: { _error: unknown }): void {
    this._capture?.(track);
    if (track === this._clock) this._clock = null;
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
    engine._flush();
    if (this._status !== 'running') return;
    // Одна фаза на всю команду. JS считывает её до снятия нативного источника.
    let now: number | undefined;
    const phase = {}, native: Surface[] = [];
    const apply = (group: Surface): void => { now = group._control(action, time, this, undefined, now, phase); };
    engine._operations++;
    const failures = attemptAll(this._groups, group => group._native ? native.push(group) : apply(group));
    attemptAll(native, apply, failures);
    engine._operations--;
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

// За время запуска сотен эффектов короткий переход уже теряет первый кадр.
// Авторские кадры, задержки и долгие движения остаются на собственных часах.
const FRAME_BATCH = 64;
const SHORT_MS = 500;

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
  private _promoteAfterPaint = 0;
  private _written: string | undefined;
  _token: Promise<Animation> | undefined;
  constructor(readonly _engine: Runtime, readonly _element: Element, readonly _key: string) {}
  _lock(busy: boolean): void {
    if (this._busy === busy) {
      if (busy) failMotion('Повторный вход');
      return;
    }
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
    if (track) {
      const { _unit, _theme, _to } = track._segment;
      const _coordinates = [...track._value], _velocity = [...track._velocity];
      // Resolve once on takeover or stop, never during a render loop.
      if (_theme) {
        const target = point(key, this._engine._resolveValue(this._element, key, _theme));
        for (let i = 0; i < 4; i++) {
          const delta = target._coordinates[i]! - _to[i]!;
          _coordinates[i] += delta * track._p;
          _velocity[i] += delta * track._dp;
        }
      }
      return { _coordinates, _unit, _velocity };
    }
    if (this._transforms) return { _coordinates: [this._transforms[key]!], _unit: '', _velocity: zeroVelocity };
    const text = this._engine._host.styles(this._element).getPropertyValue(key);
    return { ...point(key, key === 'opacity' ? text === '' ? 1 : Number(text) : text || 0), _velocity: zeroVelocity };
  }
  // Native currentTime уже находится на исходной шкале Program.
  _position(track: Track, now: number, local: CSSNumberish | null | undefined): number {
    if (track._paused || (this._native ? !this._token : !track._rate)) return track._elapsed;
    if (!this._native && this._engine._host === defaultHost) {
      const clock = track._owner!._source();
      if (clock?._phase === track._phase && clock._origin === track._origin && clock._rate === track._rate)
        local = clock._group._native?.currentTime;
    }
    const time = Number.isFinite(local) ? local as number : this._native ? track._elapsed
      : track._elapsed + Math.max(0, now - track._stamp) * track._rate;
    return Math.min(track._duration, Math.max(0, time));
  }
  _sync(now?: number, overwrite?: (track: Track) => boolean, adjust?: (track: Track) => number | undefined): number {
    this._lock(true);
    try {
      now ??= number(this._engine._host.now(), 'clock');
      const local = this._native?.currentTime;
      for (const track of this._tracks) {
        if (overwrite && !overwrite(track)) continue;
        // Первый кадр начинает отсчёт с момента ввода по тем же часам.
        // Виртуальный rAF не обязан разделять время нативных эффектов.
        if (!track._elapsed && track._phase._frame !== undefined && now === this._engine._inputTime()) track._stamp = track._phase._frame;
        if (!overwrite) track._elapsed = this._position(track, now, local);
        track._stamp = Math.max(track._stamp, now);
        // Advance on the old clock, but sample only the pose and velocity we will publish.
        this._sample(track, adjust?.(track));
      }
      return now;
    } finally { this._lock(false); }
  }
  _sample(track: Track, rate: number = this._native?.playbackRate ?? track._rate): void {
    track._segment = sample(track._program, track._elapsed, track._value, track._velocity,
      track._paused ? 0 : rate, track._flight, track);
  }
  private _text(at: 0 | 1 | 2 = 0, intermediate?: boolean, freeze?: boolean): string {
    const state = this._nextTransforms;
    if (state) {
      for (const track of this._tracks) state[track._program._key] = coordinates(track, at)[0]!;
      // У нативной пары одинаковый список функций даже на нулевом угле.
      // При управлении нужна точность полной формы (см. seek(1 мс)).
      const xy = !at && translation(state);
      return xy && !state.x && !state.y ? 'none' : transform(state, xy && intermediate);
    }
    const track = this._tracks[0]!, segment = track._segment;
    if (segment._theme) {
      if (freeze) return format(this._key, this._read(this._key)._coordinates, segment._unit);
      if (track._elapsed >= segment._end) return segment._theme;
      const text = themeColor(segment, track._value, track._p);
      if (text) return text;
    }
    return format(this._key, coordinates(track, at), segment._unit);
  }
  _render(intermediate?: boolean, freeze?: boolean): void {
    if (!this._tracks.length) return;
    this._lock(true);
    const effect = this._native;
    if (effect) this._native = this._token = undefined;
    try {
      const style = (this._element as HTMLElement).style;
      style.setProperty(this._key, this._text(0, intermediate, freeze));
      if (this._nextTransforms) {
        if (!intermediate) this._written = this._inline();
        // Утверждаем только принятую браузером позу.
        const previous = this._transforms;
        this._transforms = this._nextTransforms;
        this._nextTransforms = previous;
      }
    } catch (error) {
      this._lock(false);
      try { effect?.cancel(); } catch { /* ошибка CSS-записи остаётся причиной */ }
      throw error;
    }
    this._lock(false);
    effect?.cancel();
  }
  _attach(track: Track, previous?: Track): void {
    const tracks = this._tracks.slice();
    tracks[previous ? tracks.indexOf(previous) : tracks.length] = track;
    // Фаза общая для одного вызова, а время конца — только для осей этой
    // карточки. Пауза до первого кадра не должна разъединить их шкалы.
    if (tracks.length > 1 && !track._reduced) for (const t of tracks) {
      if (t._phase === track._phase) t._duration = track._duration = Math.max(track._duration, t._duration);
    }
    this._tracks = tracks;
    if (previous) this._end(previous, false);
  }
  _end(track: Track, natural: boolean, failure?: { _error: unknown }): void {
    const owner = track._owner;
    if (!owner) return;
    track._owner = undefined;
    if (this._tracks.includes(track)) this._tracks = this._tracks.filter(current => current !== track);
    // Черновые keyframes и отказавшая запись не меняют начало следующей цели.
    if (this._nextTransforms) this._nextTransforms[track._program._key] = this._transforms![track._program._key]!;
    if (this._tracks.length === 0) {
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
  _publish(batchTime?: number): void {
    if (!this._tracks.length || this._token) return;
    let write = !!this._native, promote = false;
    for (const track of this._tracks) {
      const path = track._program, first = path._segments[0]!;
      if (batchTime !== undefined && !track._elapsed && path._identity && path._duration <= SHORT_MS && !first._at) {
        track._live = true;
        track._stamp = batchTime;
      }
      const spring = this._transforms && first._timing._spring;
      if (track._elapsed >= track._duration || !track._live && !(spring && path._identity)) write = true;
      else if (track._live && spring) promote = true;
    }
    if (write) {
      this._render();
      for (const track of this._tracks) if (track._elapsed >= track._duration) this._end(track, true);
    }
    // Ввод бывает и до, и после отрисовки. Строим поворот лишь для цели,
    // пережившей целый кадр.
    if (promote && this._element.ownerDocument) {
      this._promoteAfterPaint = 2;
      this._engine._wake(this);
    } else this._reconcile();
  }
  _reconcile(paintedSince?: number): void {
    this._promoteAfterPaint = 0;
    try {
      const active = this._tracks;
      if (this._native || !active.some(moving)) return this._engine._idle(this);
      // После явной фазы сосед может ещё не нарисовать свой кадр. До этого его время не сравниваем.
      if (paintedSince !== undefined && active.some(track => track._stamp < paintedSince)) this._promoteAfterPaint = 1;
      const first = active[0]!, seg = first._program._segments[0]!;
      const element = this._element, key = this._key;
      const delay = seg._at;
      const ready = !this._promoteAfterPaint && nativeProperties.includes(key) && first._rate > 0 &&
        typeof element.animate === 'function' && active.every(t => !t._paused && t._rate === first._rate &&
          t._elapsed === first._elapsed && t._stamp === first._stamp && t._duration === first._duration &&
          t._program._segments.length === 1 && t._program._segments[0]!._at === delay);
      if (!ready || key === 'opacity' && !(Math.min(seg._from[0]!, seg._to[0]!) >= 0 && Math.max(seg._from[0]!, seg._to[0]!) <= 1))
        return this._engine._wake(this);
      let duration = seg._end - delay, easing = seg._timing._cssEase, frames: PropertyIndexedKeyframes | undefined, flight: Flight | undefined;
      if (seg._timing._spring) {
        if (!element.ownerDocument && active.some(t => t._live)) return this._engine._wake(this);
        const plan = turn(active, this._nextTransforms);
        if (!plan) return this._engine._wake(this);
        [flight, easing, frames] = plan;
        duration = flight._duration;
      } else if (!easing || !active.every(t => !t._live && t._program._segments[0]!._end === seg._end &&
        nativeEase(t._program) === easing)) return this._engine._wake(this);
      this._lock(true);
      if (!this._engine._host.supports(easing)) {
        this._lock(false);
        return this._engine._wake(this);
      }
      // Удерживаем позу до конца сцены без JS-кадров. seek назад по-прежнему видит весь шаг.
      const endDelay = Math.max(0, first._duration - delay - duration);
      const effect = this._native = element.animate(frames ?? [{ [key]: this._text(1) }, { [key]: this._text(2) }],
        { delay, duration, endDelay, easing, fill: 'both' });
      this._written = this._inline();
      this._watch(effect);
      for (const track of active) {
        track._flight = flight;
        track._owner!._clock = track;
      }
      // Новый effect ещё не передан потребителю; сначала скорость, затем точная поза.
      if (first._rate !== 1) effect.playbackRate = first._rate;
      if (first._elapsed) effect.currentTime = first._elapsed;
      const start = effect.timeline?.currentTime;
      // До первого кадра пользователь может синхронно вызвать pause/seek.
      // В Firefox пауза уже запущенного эффекта рисует время между кадрами.
      if (typeof start === 'number') queueMicrotask(() => {
        if (effect !== this._native) return;
        try {
          if (effect.pending && effect.playState === 'running' && effect.playbackRate > 0) {
            const time = Number(effect.currentTime);
            effect.startTime = start - time / effect.playbackRate;
            effect.currentTime = time;
          }
        } catch (error) { this._fail(error); }
      });
      this._lock(false);
      this._engine._idle(this);
    } catch (error) { this._lock(false); this._fail(error); throw error; }
  }
  _watch(effect: Animation): void {
    const token = this._token = effect.finished;
    if (typeof token?.then !== 'function') failMotion('Нет Animation.finished');
    const settle = (natural: boolean, error?: unknown): void => {
      if (this._token !== token || this._native !== effect) return;
      if (!natural && (error as { name?: string })?.name !== 'AbortError') { this._fail(error); return; }
      const completed = this._owned();
      if (!natural) this._native = this._token = undefined;
      try {
        for (const [track] of completed) {
          if (natural) track._elapsed = track._duration;
          this._sample(track);
        }
        if (natural || this._written === this._inline()) this._render();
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
      if (!selected.some(owns)) return now;
      if (this._busy) {
        this._engine._after(() => this._control(action, time, owner, selected, undefined, phase));
        return now;
      }
      const whole = effect && selected === this._tracks && selected.every(owns);
      if (whole && action === 'seek') {
        this._lock(true);
        try {
          const first = selected[0]!;
          if (time < first._duration &&
              effect.playState === 'running' && effect.finished === this._token && effect.playbackRate === first._rate) {
            for (const track of selected) { track._origin = track._elapsed = time; track._phase = phase; }
            if (effect.pending) effect.playbackRate = first._rate;
            effect.currentTime = time;
            return now;
          }
        } finally { this._lock(false); }
      }
      // Явная фаза JS заменяет только выбранные часы, не материализуя соседей.
      const seek = action === 'seek', finish = action === 'finish';
      const overwrite = !effect && (seek || finish);
      let retained = false;
      now = this._sync(now, overwrite ? owns : undefined, track => {
        if (!owns(track)) return;
        track._phase = phase; track._origin = seek ? time : track._elapsed;
        if (typeof action === 'function') {
          if (action(track, whole && track === selected[0] ? effect : undefined)) retained = true;
        } else if (action === 'pause' || action === 'play') track._paused = action === 'pause';
        else if (seek) track._elapsed = Math.min(time, track._duration);
        else if (finish) track._elapsed = track._duration;
        if (!retained) return track._rate;
      });
      if (retained) return now;
      if (overwrite) paintedSince = now;
      this._render(false, action === 'stop');
      for (const track of selected) {
        if (!owns(track)) continue;
        if (action === 'stop') this._end(track, false);
        else if (finish || (seek || typeof action === 'function' && !track._paused) && ended(track))
          this._end(track, true);
      }
    } catch (error) { this._fail(error); throw error; }
    this._reconcile(paintedSince);
    this._engine._flush();
    return now;
  }
  _paint(now?: number): number | undefined {
    if (this._native || this._tracks.length === 0) return now;
    try {
      // Обычный кадр обновляет каждый канал один раз. Завершение и передача
      // отдельных осей требуют второго обхода только на границе движения.
      now = this._sync(now);
      const complete = this._tracks.some(done);
      this._render(!complete);
      if (complete) {
        for (const track of this._tracks) if (done(track)) this._end(track, true);
        if (!this._tracks.some(moving)) this._engine._idle(this);
      }
    } catch (error) { this._fail(error); return now; }
    if (this._promoteAfterPaint && !--this._promoteAfterPaint) try { this._reconcile(); }
    catch { /* Reconcile уже отклонил своих владельцев; остальные поверхности продолжают кадр. */ }
    return now;
  }
}

export class Runtime {
  readonly _surfaces: WeakMap<Element, Record<string, Surface>> = new WeakMap();
  private readonly _active = new Set<Surface>();
  private _offRender: (() => void) | true | undefined;
  private readonly _pending: Array<() => void> = [];
  private readonly _dirty = new Set<Surface>();
  private _batchTime?: number;
  private _draining = false;
  _operations = 0;
  constructor(readonly _host: RuntimeHost = defaultHost) {}
  private _onTimeline = true;
  _inputTime(): number | undefined {
    const time = this._onTimeline && this._host === defaultHost && globalThis.document?.timeline?.currentTime;
    if (typeof time === 'number') return time;
  }
  _after(action: () => void): void {
    if (this._pending.push(action) === 1) queueMicrotask(() => this._flush());
  }
  _flush(): void {
    if (this._pending.length === 0 || this._draining || this._operations) return;
    this._draining = true;
    const failures = attemptAll(this._pending, action => action());
    this._pending.length = 0; this._draining = false;
    rethrow(failures, 'Ошибки управления');
  }
  _wake(surface: Surface): void {
    this._active.add(surface);
    if (this._offRender) return;
    // Резервируем подписку до входа в host.frame.render.
    this._offRender = true;
    const teardown = (): void => {
      this._offRender = undefined;
      for (const current of [...this._active]) current._control('stop', 0);
    };
    try {
      this._offRender = this._host.frame.render(now => {
        this._onTimeline = now === globalThis.document?.timeline?.currentTime;
        for (const surface of [...this._active]) now = surface._paint(now);
        this._flush();
      }, { onTeardown: teardown });
      if (this._active.size === 0) this._idle(surface);
    } catch (error) {
      this._offRender = undefined;
      // Инициатора очищает _reconcile; общий отказ касается и других подписчиков.
      for (const current of [...this._active]) if (current !== surface) current._fail(error);
      throw error;
    }
  }
  _idle(surface: Surface): void {
    this._active.delete(surface);
    if (!surface._tracks.length && surface._key !== 'transform') {
      const groups = this._surfaces.get(surface._element)!;
      if (groups[surface._key] === surface) delete groups[surface._key];
    }
    if (this._active.size || this._offRender === true) return;
    const render = this._offRender;
    this._offRender = undefined;
    render?.();
  }
  _resolveValue(element: Element, key: string, value: MotionScalar): MotionScalar {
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
    failMotion(`${key}: CSS var не найдена: ${value}`);
  }
  _draft(input: MotionTarget, props: readonly PropertyInput[], clock: Timing, offset = 0,
    origin?: (element: Element, key: string) => Point | undefined, terminal?: boolean): Draft[] {
    const elements = targets(input);
    if (elements.length * props.reduce((sum, p) => sum + p._values.length, 0) > MAX_CHANNELS) failMotion('Лимит значений');
    const reduced = clock._reduced || (terminal ?? this._host.reduced());
    let author: Timing | undefined;
    const result: Draft[] = [];
    let now = this._inputTime() ?? this._batchTime;
    for (let i = 0; i < elements.length; i++) {
      const element = elements[i]!;
      let groups = this._surfaces.get(element);
      if (!groups) { groups = Object.create(null) as Record<string, Surface>; this._surfaces.set(element, groups); }
      let axes: Surface | undefined;
      for (let j = 0; j < props.length; j++) {
        const { _key: key, _literal: literal, _authored: authored, _values } = props[j]!;
        // Только оси transform делят состояние до принятия. Скалярный Draft
        // не попадает в реестр, поэтому отказу не нужна очистка.
        const transform = isTransform(key);
        const group = transform ? groups.transform ??= new Surface(this, element, 'transform')
          : groups[key] ?? new Surface(this, element, key);
        if (group !== axes) {
          if (transform) { axes = group; group._refresh(); }
          if (group._busy) failMotion('Повторный вход');
          // Input may precede render every frame. Sample before replacing the goal.
          if (group._token || group._tracks.some(t => t._live)) now = group._sync(now);
        }
        // Первая цель даёт образец на свойство. У неявного старта сверяем и позу, и скорость.
        let spec = i && literal && !clock._stagger ? result[j]!._program : undefined;
        if (!spec || !authored) {
          const values = literal ? _values : _values.map(v => this._resolveValue(element, key, v));
          const explicit = authored ? point(key, values[0]!) : origin?.(element, key);
          const current = explicit ? { ...explicit, _velocity: zeroVelocity } : group._read(key);
          if (!spec || !sameOrigin(spec._segments[0]!, current)) {
            const timing = authored ? author ??= authoredTiming(clock) : clock;
            spec = program(key, current, values, authored, timing, current._velocity, offset + i * clock._stagger, _values);
          }
        }
        result.push({ _group: group, _program: spec, _reduced: reduced });
      }
    }
    return result;
  }
  _execute(drafts: readonly Draft[], liveInput = false): Playback {
    const run = new Run(0);
    const phase = { _frame: this._inputTime() }, touched = new Set<Surface>();
    let now = this._batchTime;
    try {
      for (const draft of drafts) {
        now ??= number(this._host.now(), 'clock');
        const path = draft._program;
        const group = this._surfaces.get(draft._group._element)![draft._group._key] ??= draft._group;
        if (!liveInput || this._host !== defaultHost) group._refresh();
        const existing = group._track(path._key);
        let live = false;
        if (!draft._reduced && path._identity && existing?._program._identity) {
          if (!existing._reduced && same(path._identity, existing._program._identity)) { run._own(existing); continue; }
          // Несколько целей до первого вывода — один старт, а не перехват.
          // После начала движения не перезапускаем эффект на каждом событии.
          live = liveInput && !existing._origin && moving(existing) && (existing._live ||
            !this._dirty.has(group) && (!!path._segments[0]!._timing._spring || !!group._native && existing._elapsed < 34));
        }
        if (group._busy) failMotion('Повторный вход');
        if (group._token) {
          // Прямой animate уже прочитал нативную фазу при подготовке первой оси.
          if (!liveInput) group._sync(now);
          group._token = undefined;
        }
        touched.add(group);
        const track = draft as Track;
        track._live = live;
        track._group = group; track._value = []; track._velocity = [];
        track._owner = undefined; track._duration = path._duration;
        track._elapsed = draft._reduced ? path._duration : 0;
        track._rate = 1; track._paused = false; track._stamp = now; track._phase = phase; track._origin = 0;
        group._sample(track);
        run._own(track, draft._reduced); group._attach(track, existing);
        if (live && path._duration) this._wake(group);
      }
      if (!touched.size) { run._complete(); return run; }
      if (run.duration && drafts[0]!._group._element.ownerDocument) {
        if (!this._dirty.size) {
          this._batchTime = now;
          this._after(() => {
            const batch = this._dirty.size >= FRAME_BATCH ? now : undefined;
            this._batchTime = undefined;
            for (const group of this._dirty) {
              this._dirty.delete(group);
              try { group._publish(batch); } catch (error) { group._fail(error); }
            }
          });
        }
        for (const group of touched) {
          this._dirty.add(group);
          // Only live input can consume the reserved frame before the next event.
          if (liveInput && this._dirty.size === FRAME_BATCH) this._wake(group);
        }
      } else {
        for (const group of touched) { this._dirty.delete(group); group._publish(); }
        this._flush();
      }
    } catch (error) { run._error(error); throw error; }
    return run;
  }
  animate(target: MotionTarget, props: MotionProperties, options?: MotionOptions): Playback {
    const input = properties(props);
    const clock = timing(options);
    return this._execute(this._draft(target, input, clock), true);
  }
}

export const runtime: Runtime = /* @__PURE__ */ new Runtime();
export function animate(target: MotionTarget, props: MotionProperties, options?: MotionOptions): Playback {
  return runtime.animate(target, props, options);
}
