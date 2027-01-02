import { FINISHED, STOPPED, failMotion, number, timing } from './model.js';
import { segment, nativeEase } from './program.js';
import type { MotionEase, MotionOptions, MotionResult, MotionSpring, Playback, PlaybackState } from './types.js';

interface LayoutCommon { readonly delay?: number; readonly reducedMotion?: 'user' | 'always' }
export type LayoutOptions = LayoutCommon & (
  | { readonly spring?: MotionSpring; readonly duration?: never; readonly ease?: never }
  | { readonly duration?: number; readonly ease?: Exclude<MotionEase, (p: number) => number>; readonly spring?: never }
);
interface Transition {
  readonly ready: Promise<void>;
  readonly finished: Promise<void>;
  readonly updateCallbackDone: Promise<void>;
  skipTransition(): void;
}
interface Session {
  _root: Element;
  _document: Document;
  _transition?: Transition;
  _style?: HTMLStyleElement;
  _effects: Animation[];
  _name: string;
  _previousName: string;
  _previousPriority: string;
}
function clearStyles(session: Session): void {
  const css = (session._root as HTMLElement).style;
  try {
    if (css.getPropertyValue('view-transition-name') === session._name) {
      if (session._previousName) css.setProperty('view-transition-name', session._previousName, session._previousPriority);
      else css.removeProperty('view-transition-name');
    }
  } finally {
    const style = session._style; session._style = undefined; style?.remove();
  }
}
const owners = new WeakMap<Document, LayoutRun>();
let serial = 0;

class LayoutRun implements Playback {
  declare private _session: Session | undefined;
  declare private _mutate: (() => void | Promise<void>) | undefined;
  private _status: PlaybackState = 'running';
  declare private _resolve: (result: MotionResult) => void;
  declare private _reject: (error: unknown) => void;
  declare private _terminal: MotionResult | undefined;
  private _settled = false;
  declare private _requestedTime: number | undefined;
  readonly duration: number;
  readonly finished: Promise<MotionResult>;
  constructor(root: Element, mutate: () => void | Promise<void>, options?: LayoutOptions) {
    const config = timing(options as MotionOptions | undefined);
    if (!config._cssEase) failMotion('layout использует CSS easing');
    const win = root.ownerDocument.defaultView;
    const reduced = config._reduced || win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    // Layout already owns normalized progress. It needs timing, not a CSS parser.
    const progress = segment({ _coordinates: [0], _unit: '' }, { _coordinates: [1], _unit: '' },
      [], config, config._delay, config._duration ?? 0);
    this.duration = reduced ? 0 : progress._end;
    this.finished = new Promise((yes, no) => { this._resolve = yes; this._reject = no; });
    void this.finished.catch(() => {});
    this._mutate = mutate;
    const session: Session = this._session = { _root: root, _document: root.ownerDocument, _effects: [], _name: `lab-motion-${++serial}`,
      _previousName: '', _previousPriority: '' };
    owners.get(session._document)?.stop(); owners.set(session._document, this);
    const inline = (root as HTMLElement).style;
    session._previousName = inline.getPropertyValue('view-transition-name');
    session._previousPriority = inline.getPropertyPriority('view-transition-name');
    const native = session._document.startViewTransition;
    const css = win?.CSS;
    const property = 'animation-timing-function';
    const easing = this.duration && typeof native === 'function' && css &&
      (!config._spring || css.supports(property, 'linear(0, 1)')) && nativeEase(progress);
    if (!easing || !css.supports(property, easing)) {
      void this._commit().then(() => this._complete(), error => this._complete({ _error: error }));
      return;
    }
    try {
      inline.setProperty('view-transition-name', session._name);
      const style = session._document.createElement('style'); session._style = style;
      style.textContent = `::view-transition-group(${session._name}){animation-duration:${this.duration - config._delay}ms;animation-delay:${config._delay}ms;animation-timing-function:${easing}}::view-transition-old(root),::view-transition-new(root){animation:none;mix-blend-mode:normal}`;
      (session._document.head ?? session._document.documentElement).append(style);
      const transition = native.call(session._document, () => this._commit());
      session._transition = transition;
      void transition.ready.then(() => this._ready(), () => {});
      void transition.updateCallbackDone.catch(error => this._complete({ _error: error }));
      void transition.finished.then(() => this._complete(), error => this._complete({ _error: error }));
    } catch (error) { this._complete({ _error: error }); throw error; }
  }
  get state(): PlaybackState { return this._status; }
  private _inactive(): boolean { return this._settled || this._terminal !== undefined; }
  private _release(cancel: boolean): void {
    const session = this._session; this._session = undefined;
    if (!session) return;
    if (owners.get(session._document) === this) owners.delete(session._document);
    try { if (cancel) session._transition?.skipTransition(); }
    finally { clearStyles(session); }
  }
  private _complete(failure?: { _error: unknown }): void {
    if (this._settled) return;
    this._settled = true; this._mutate = undefined;
    try { this._release(!!failure); } catch (error) { failure ??= { _error: error }; }
    if (failure) { this._status = 'failed'; this._reject(failure._error); }
    else { const result = this._terminal ?? FINISHED; this._status = result.status; this._resolve(result); }
  }
  private _stopWith(result: MotionResult): void {
    if (this._inactive()) return;
    this._terminal = result; this._status = result.status;
    try { this._release(true); } catch (error) { this._complete({ _error: error }); }
  }
  private _apply(): void {
    for (const effect of this._session?._effects ?? []) {
      if (this._status === 'paused') effect.pause(); else effect.play();
      if (this._requestedTime !== undefined) effect.currentTime = this._requestedTime;
    }
    this._requestedTime = undefined;
  }
  pause(): void { if (!this._inactive()) { this._status = 'paused'; if (this._session?._effects.length) this._apply(); } }
  play(): void { if (!this._inactive()) { this._status = 'running'; if (this._session?._effects.length) this._apply(); } }
  seek(milliseconds: number): void {
    if (this._inactive()) return;
    this._requestedTime = number(milliseconds, 'seek', 0);
    if (this._requestedTime >= this.duration) this._stopWith(FINISHED);
    else if (this._session?._effects.length) this._apply();
  }
  stop(): void { this._stopWith(STOPPED); }
  finish(): void { this._stopWith(FINISHED); }
  private async _commit(): Promise<void> {
    const action = this._mutate; this._mutate = undefined;
    await action?.();
  }
  private _ready(): void {
    const session = this._session;
    if (!session || this._inactive()) return;
    try {
      session._effects = session._document.getAnimations().filter(effect => {
        const pseudo = (effect.effect as (KeyframeEffect & { pseudoElement?: string }) | null)?.pseudoElement;
        return typeof pseudo === 'string' && pseudo.includes(session._name);
      });
      if (this._status === 'paused' || this._requestedTime !== undefined) this._apply();
    } catch (error) { this._complete({ _error: error }); }
  }
}

/** Обновляет приложение один раз; временные снимки принадлежат браузеру. */
export function layout(root: Element, mutate: () => void | Promise<void>, options?: LayoutOptions): Playback {
  if (!root?.ownerDocument || typeof root.getBoundingClientRect !== 'function' || !(root as HTMLElement).style)
    failMotion('layout ожидает DOM-элемент');
  if (typeof mutate !== 'function') failMotion('layout ожидает функцию изменения DOM');
  return new LayoutRun(root, mutate, options);
}
