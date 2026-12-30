/**
 * animate/waapi-unit.ts — compositor-движок одной группы каналов ./animate.
 *
 * Условие маршрута (решает фасад): spring-режим + compositor-eligible группа
 * (transform | opacity) + tier 'compositor' (resolveCompositorTier). Один юнит =
 * ОДНА нативная Animation: Chromium/Firefox получают два кадра + linear(),
 * WebKit — явные кадры той же кривой + обычный linear. Устойчивый режим — ноль
 * работы главного потока; каскад — нативная задержка WAAPI.
 *
 * Прерывания (retarget через фасад / pause / seek) — канон CompositorSpring:
 * serialized snapshot по native currentTime (без style/layout) + cancel +
 * re-emit с правым slope фактического сегмента. cancel()/pause()
 * фиксируют значение инлайн ДО cancel Animation — элемент не мигает к базе.
 *
 * Завершение: representable deadline обслуживает setTimer-шов. Для диапазона
 * больше host timer native Animation.finished — основной clock; duck-цель без
 * finished просыпается bounded timer-ом и сверяется с currentTime/now.
 *
 * Несколько transform-каналов делят одну Animation только когда все движущиеся
 * каналы имеют строго общий нормализованный v0; точные константы кривую не
 * ограничивают. Иначе фасад выбирает независимые main-thread каналы. На
 * численной границе, где публичные keyframes не представляют live-импульс,
 * handoff остаётся fail-closed со старым owner. Rendered clamping, non-affine
 * format и меняющийся underlying лежат за границей гарантии.
 */

import { type SetTimerFn } from '../compositor/core.js';
import {
  DEFAULT_TOLERANCE,
  tryCompileSpringExecutionArtifactTupleUnchecked,
  type SpringExecutionArtifactTuple,
  type SpringSerializedSamples,
} from '../compositor/curve.js';
import { requiresExplicitSpringKeyframes } from '../compositor/detect.js';
import { MotionParamError } from '../errors.js';
import {
  animationTimeOrFallback,
  sampleSerializedSpringIntoUnchecked,
  scaleSerializedVelocity,
} from '../compositor/sample.js';
import type { SpringParams } from '../spring.js';
import { buildTransform } from '../value/transform.js';
import {
  settleChannels,
  writeChannels,
  storeChannels,
  channelAt,
  rebaseNumericChannels,
  sharedV0,
  type AnimatableElement,
  type ChannelSnapshot,
  type CssChannel,
  type GroupKey,
  type GroupOwner,
  type GroupRecord,
  type NumericChannel,
} from './channels.js';
import { MainUnit, type Tween, segment, progressAt, offset } from './main-unit.js';
import { STANDARD_EASING_COORDS } from '../internal/motion-defaults.js';
import { SurfaceBatch } from './surface-batch.js';

// Sampler синхронен и чист: единый scratch безопасен между unit и не создаёт
// объект на каждый compositor-run.
const SPRING_SAMPLE = { value: 0, velocity: 0 };

// Constructor и resolve снимаются вместе при загрузке модуля: lifecycle не
// зависит ни от queueMicrotask, ни от поздней подмены globalThis.Promise.
const INTRINSIC_PROMISE = Promise;
const INTRINSIC_RESOLVE = INTRINSIC_PROMISE.resolve.bind(INTRINSIC_PROMISE);
const PROMISE_JOB = INTRINSIC_RESOLVE();

// HTML timers clamp delays above signed int32. Это граница платформы, а не
// настраиваемый лимит.
const MAX_TIMER_MS = 2 ** 31 - 1;

interface WaapiAnimation {
  cancel?: () => void;
  currentTime?: number | null;
  finished?: PromiseLike<unknown>;
}

/** Duck-контракт WAAPI-цели фасада (Element.animate → {cancel}). */
export interface WaapiTarget extends AnimatableElement {
  animate(
    keyframes: Record<string, string | number>[],
    timing: Record<string, unknown>,
  ): WaapiAnimation;
}

export interface WaapiUnitOptions {
  readonly _el: WaapiTarget;
  readonly _group: GroupKey; // 'transform' | 'opacity'
  readonly _record: GroupRecord;
  readonly _numeric: NumericChannel[];
  readonly _transform: Record<string, number> | undefined;
  /** Нужна только для пересчёта пружины; tween продолжает исходную шкалу. */
  readonly _spring: SpringParams | undefined;
  readonly _delayMs: number;
  readonly _now: () => number;
  readonly _setTimer: SetTimerFn;
  /** Один lazy getter: чистый WAAPI не создаёт main kernel. */
  readonly _getBatch: () => SurfaceBatch;
  readonly _onDone: (natural: boolean) => void;
  /** Plan-фаза уже доказала и скомпилировала exact WAAPI-кривую. */
  readonly _artifact: SpringExecutionArtifactTuple | Tween;
}

/** Compositor-прогон группы: Element.animate + piecewise-прерывания. */
export class WaapiUnit implements GroupOwner {
  private _o: WaapiUnitOptions | undefined;
  private _paused = false;
  /** Блокирует реентрантные controls, пока terminal pose/семантика фиксируются. */
  private _locked = false;
  private _anim: WaapiAnimation | undefined;
  /**
   * Редкий exact-handoff: нормализованная WAAPI-кривая не кодирует абсолютный
   * импульс при нулевой/чрезмерно малой оставшейся амплитуде, live — кодирует.
   * Wrapper остаётся owner и публичным control, поэтому aggregate не меняется.
   */
  private _delegate: MainUnit | undefined;
  private _timerCancel: (() => void) | undefined;
  /** Natural wake может опередить публикацию owner. */
  private _pendingNatural = false;
  private _startTime = 0;
  private _startDelay = 0;
  private _durationMs = 0;
  private _samples: SpringSerializedSamples | undefined;

  constructor(opts: WaapiUnitOptions) {
    this._o = opts;
    this._emit(opts._delayMs, opts._artifact, opts._numeric);
  }

  // ── GroupOwner ────────────────────────────────────────────────────────────

  _capture(): void {
    if (!this._o) return;
    const rec = this._o!._record;
    if (this._delegate || rec._transition || this._locked) return;
    // currentTime — hostile host-boundary: nested animate не должен успеть
    // опубликовать owner, после чего внешний снимок перезапишет новое видимое
    // поколение. Общий commit-reservation даёт nested-вызову штатный LM157.
    rec._transition = true;
    try {
      this._syncSnapshot();
    } finally {
      rec._transition = false;
    }
  }

  _captureNum(key: string): ChannelSnapshot | undefined {
    if (!this._o) return undefined;
    if (this._delegate) return this._delegate._captureNum(key);
    const ch = this._o._numeric.find((c) => c._key === key);
    if (ch) return ch;
    const frozen = this._o._transform?.[key];
    return frozen === undefined ? undefined : { _value: frozen, _velocity: 0 };
  }

  _captureCss(): CssChannel | undefined {
    return undefined; // css-каналы на compositor-путь не маршрутизируются
  }

  _numericKeys(): readonly string[] {
    return Object.keys(this._o?._transform ?? {});
  }

  _supersede(replacement?: () => void): void {
    if (!this._o) {
      return;
    }
    if (this._locked) throw new MotionParamError('LM157');
    this._stop(false, replacement);
  }

  /** Откат ещё не опубликованного successor без inline-записи. */
  _rollback(): void {
    if (!this._o) return;
    this._transaction(() => {
      this._detach();
      this._finish(false);
    });
  }

  // ── Контролы ──────────────────────────────────────────────────────────────

  pause(): void {
    if (this._blocked() || this._paused) return;
    this._transaction(() => {
      if (this._delegate) this._delegate.pause();
      else {
        this._syncSnapshot();
        this._holdInline();
        this._detach();
      }
      this._paused = true;
    });
  }

  play(): void {
    if (this._blocked() || !this._paused) return;
    if (this._delegate) {
      // Wrapper меняет состояние только после успешной подписки delegate:
      // бросок оставляет оба уровня повторяемо paused.
      this._transaction(() => {
        this._delegate!.play();
        this._paused = false;
      });
      return;
    }
    this._restartFromSnapshot();
  }

  /** Перемотка к времени прогона: на паузе фиксирует позу, иначе продолжает. */
  seek(tMs: number): void {
    if (this._blocked() || !Number.isFinite(tMs)) return;
    if (this._delegate !== undefined) {
      this._transaction(() => this._delegate!.seek(tMs));
      return;
    }
    if ('_type' in this._o!._artifact && tMs >= this._durationMs) return this._complete();
    this._snapshotAt(Math.max(0, tMs));
    if (this._paused) {
      // Ползунок меняет позу на той же кривой; пере-сев нужен лишь при play().
      this._transaction(() => this._holdInline());
      return;
    }
    this._restartFromSnapshot();
  }

  /** Стоп в текущей позиции: инлайн-фиксация ДО cancel (без отката к базе). */
  cancel(): void {
    if (!this._blocked()) this._stop(true);
  }

  private _stop(cancel: boolean, replacement?: () => void): void {
    this._transaction(() => {
      const live = this._delegate;
      if (live) return cancel ? live.cancel() : live._supersede(replacement);
      // При supersede план уже прочёл часы. Сохраняем старый effect,
      // пока и inline hold, и replacement не прошли успешно.
      if (cancel) this._syncSnapshot();
      this._holdInline();
      replacement?.();
      this._detach();
      this._writeBack();
      this._finish(false);
    });
  }

  // ── Приватное ─────────────────────────────────────────────────────────────

  /** Коммит плана в Element.animate (канон _emitCompositor CompositorSpring). */
  private _localMs = 0;
  private _emit(delayMs: number, artifact: SpringExecutionArtifactTuple | Tween, numeric: NumericChannel[]): void {
    const o = this._o!;
    const frames: Record<string, string | number>[] = [];
    let samples: SpringSerializedSamples | undefined;
    let durationMs: number;
    let easing = 'linear';
    if ('_type' in artifact) {
      durationMs = artifact._durationMs;
      const count = numeric[0]!._stops!.length;
      const curve = `cubic-bezier(${STANDARD_EASING_COORDS})`;
      for (let i = 0; i < count; i++) {
        frames.push({
          offset: offset(artifact, i, count), easing: curve,
          [o._group]: this._valueAt(0, numeric, i),
        });
      }
    } else {
      samples = artifact[1];
      durationMs = artifact[2];
      const explicit = requiresExplicitSpringKeyframes();
      if (!explicit) easing = artifact[0];
      const stride = explicit ? 2 : samples.length - 2;
      for (let i = 0; i < samples.length; i += stride) {
        frames.push({ offset: samples[i]! / 100, [o._group]: this._valueAt(samples[i + 1]!, numeric) });
      }
    }
    try {
      const startTime = o._now();
      this._anim = o._el.animate(frames, {
        duration: durationMs,
        easing,
        iterations: 1,
        fill: 'both',
        composite: 'replace',
        ...(delayMs ? { delay: delayMs } : {}),
      });
      const deadline = delayMs + durationMs;
      const verify = deadline > MAX_TIMER_MS;
      const finished = verify && this._anim.finished;
      if (finished) {
        const token = (): void => {
          if (this._timerCancel === token) this._rollback();
        };
        this._timerCancel = token;
        INTRINSIC_RESOLVE(finished).then(
          () => this._wake(token, -1),
          token,
        );
      } else {
        this._armCompletion(deadline, verify ? 0 : -1);
      }
      this._startTime = startTime;
      this._startDelay = delayMs;
      this._durationMs = durationMs;
      this._samples = samples;
    } catch (error) {
      // Element.animate уже мог запустить compositor-прогон, а setTimer —
      // бросить после частичного планирования. В обоих случаях снимаем effect;
      // опубликованный paused-wrapper остаётся owner для повторного play, тогда
      // как не опубликованный constructor обязан терминализировать aggregate.
      this._transaction(() => {
        this._detach();
        if (o._record._owner !== this || !this._paused) this._finish(false);
      });
      throw error;
    }
  }

  /** Строка/число группы при прогрессе p (края — точные from/to каналов). */
  private _valueAt(p: number, numeric: NumericChannel[], i = 0): string | number {
    const o = this._o!;
    if (o._group === 'transform') {
      const state = o._transform!;
      for (const ch of numeric) state[ch._key] = channelAt(ch, p, i);
      return buildTransform(state);
    }
    return channelAt(numeric[0]!, p, i);
  }

  /** Снимок каналов при времени WAAPI (мс) из actual serialized curve. */
  private _snapshotAt(currentTimeMs: number, delayMs = 0): void {
    const track = this._o!._artifact;
    if ('_type' in track) {
      this._localMs = Math.min(this._durationMs, currentTimeMs - delayMs);
      const k = Math.max(0, this._localMs / this._durationMs);
      const channels = this._o!._numeric;
      const n = channels[0]!._stops!.length, i = segment(track, k, n);
      const p = k === 1 ? 1 : progressAt(track, k, n, i);
      const v = this._localMs < 0 || k === 1 ? 0 : progressAt(track, k, n, i, true);
      for (const ch of channels) {
        const stops = ch._stops!;
        ch._value = channelAt(ch, p, i);
        ch._velocity = scaleSerializedVelocity(v, stops[i]!, stops[i + 1]!);
      }
      return;
    }
    const r = sampleSerializedSpringIntoUnchecked(
      this._samples!,
      this._durationMs,
      currentTimeMs,
      delayMs,
      SPRING_SAMPLE,
    );
    for (const ch of this._o!._numeric) {
      // Та же устойчивая интерполяция, что у кадров WebKit: снимок MAX ↔
      // -MAX не должен телепортироваться в цель из-за переполнения.
      ch._value = channelAt(ch, r.value);
      ch._velocity = scaleSerializedVelocity(r.velocity, ch._from, ch._to);
    }
  }

  /** Нативный currentTime побеждает drifted JS clock, но не требует layout. */
  private _syncSnapshot(): void {
    if (!this._paused) this._snapshotAt(this._elapsed(false), this._startDelay);
  }

  /** Native local time, затем injected clock; -1 = pre-start/unavailable. */
  private _elapsed(fallbackPending: boolean): number {
    // NaN — ленивый sentinel: валидный native currentTime не вызывает now().
    let current = animationTimeOrFallback(this._anim, NaN);
    if (Number.isNaN(current) || (fallbackPending && current < 0)) {
      try {
        current = this._o!._now() - this._startTime;
      } catch {
        // Отказ clock означает безопасный pre-start либо fail-closed wake.
      }
    }
    // Для числового clock x-x равен нулю только при конечном x; это сохраняет
    // NaN/±Infinity как fail-closed sentinel без coercive global isFinite.
    return current - current === 0 ? current : -1;
  }

  /**
   * Пере-сев кривой из снимка: каналы продолжают from=значение снимка.
   * Разошедшиеся v0 не сжимаются в одну кривую — передаём группу в live.
   */
  private _restartFromSnapshot(): void {
    const o = this._o!;
    let artifact = o._artifact;
    let channels = o._numeric;
    if (!('_type' in artifact)) {
      channels = rebaseNumericChannels(channels);
      const v0 = sharedV0(channels);
      const spring = v0 === undefined ? undefined
        : tryCompileSpringExecutionArtifactTupleUnchecked(o._spring!, v0, DEFAULT_TOLERANCE);
      if (!spring) return this._handoffToLive();
      artifact = spring;
    }
    this._transaction(() => {
      this._detach();
      // Tween продолжает исходную кривую с текущего времени; у пружины новая фаза с нуля.
      this._emit(-this._localMs, artifact, channels);
      if (channels !== o._numeric) {
        o._numeric.length = 0;
        o._numeric.push(...channels);
      }
      this._paused = false;
    });
    this._commit();
  }

  /**
   * Атомарно переносит текущий абсолютный снимок в live. Batch берётся лениво
   * и общий для всех юнитов aggregate; inline hold предшествует cancel,
   * поэтому смена движка не раскрывает underlying style ни на один кадр.
   */
  private _handoffToLive(): void {
    const o = this._o!;
    const previousPaused = this._paused;
    const batch = o._getBatch();
    // Чтение lazy host-шва может отменить control или уже перевести его в live.
    // Вложенный delegate нельзя заменить ещё одним скрытым writer.
    if (!this._o || this._delegate !== undefined) return;
    // Принятая pause из accessor новее входного seek/play. Если host не
    // менял pause, сохраняем исходное намерение (play обязан возобновить).
    const paused = this._paused && !previousPaused;
    const rebased = rebaseNumericChannels(o._numeric);
    this._transaction(() => {
      this._holdInline();
      this._detach();
      o._numeric.length = 0;
      o._numeric.push(...rebased);
      this._paused = paused;
      try {
        this._delegate = new MainUnit({
          _el: o._el,
          _group: o._group,
          _record: o._record,
          _bound: {
            _numeric: o._numeric,
            _css: undefined,
            _transform: o._transform,
          },
          _mode: { _type: 'spring', _spring: o._spring! },
          _delayMs: 0,
          _batch: batch,
          _onDone: (natural) => this._finish(natural),
          // Wrapper и delegate — один public control: rollback обязан вернуть оба
          // уровня в retryable pause, не только live executor.
          _onRollback: () => { this._paused = true; },
          _startPaused: paused,
        });
      } catch (error) {
        // Старый compositor уже снят: терминализируем wrapper, чтобы aggregate и
        // registry не удерживали полусозданный handoff.
        this._writeBack();
        this._finish(false);
        throw error;
      }
    });
  }

  /** Инлайн-фиксация текущего значения (перед cancel — без миганья к базе). */
  private _holdInline(): void {
    const o = this._o!;
    writeChannels(o._el, o._group, o);
  }

  private _detach(): void {
    this._clearTimer();
    this._cancelAnim();
  }

  private _blocked(): boolean {
    return !this._o || this._o._record._transition || this._locked;
  }

  private _cancelAnim(): void {
    const anim = this._anim;
    this._anim = undefined;
    try {
      anim?.cancel?.();
    } catch {
      /* duck-цель могла не реализовать cancel — не роняем прерывание */
    }
  }

  /** Единая граница реентрантных host/delegate-вызовов. */
  private _transaction(action: () => void): void {
    this._locked = true;
    try {
      action();
    } finally {
      this._locked = false;
    }
  }

  private _wake(token: () => void, last: number): void {
    const elapsed = last < 0
      ? animationTimeOrFallback(this._anim, -1)
      : this._elapsed(true);
    if (this._timerCancel !== token) return;
    const activeMs = elapsed - this._startDelay;
    if ((last < 0 && elapsed < 0) || activeMs >= this._durationMs) this._complete();
    else if (!elapsed || elapsed <= last) this._rollback();
    else {
      this._armCompletion(this._durationMs - activeMs, elapsed);
    }
  }

  private _armCompletion(
    wait: number,
    last: number,
  ): void {
    let sync = true;
    let active = true;
    let hostCancel: (() => void) | undefined;
    const cancel = (): void => {
      if (!active) return;
      active = false;
      try { hostCancel?.(); } catch { /* host cleanup не блокирует lifecycle */ }
    };
    this._timerCancel = cancel;
    try {
      hostCancel = this._o!._setTimer(() => {
        if (!active || this._timerCancel !== cancel) return;
        active = false;
        if (sync) {
          if (last >= 0) void PROMISE_JOB.then(() => {
            if (this._timerCancel === cancel) this._rollback();
          });
          return;
        }
        if (last < 0) {
          this._complete();
          return;
        }
        this._wake(cancel, last);
      }, Math.min(wait, MAX_TIMER_MS));
    } catch (error) {
      cancel();
      if (this._timerCancel !== cancel) return;
      if (last <= 0) {
        this._timerCancel = undefined;
        throw error;
      }
      this._rollback();
    }
    sync = false;
    if (!active) {
      active = true;
      cancel();
      if (last < 0) this._complete();
    }
  }

  private _complete(): void {
    this._pendingNatural = true;
    this._commit();
    // Capture/host-транзакция может временно удерживать owner reservation.
    // Successor синхронно сделает supersede; failed plan оставит release этой job.
    if (this._pendingNatural) void PROMISE_JOB.then(() => this._commit());
  }

  private _clearTimer(): void {
    const cancel = this._timerCancel;
    this._timerCancel = undefined;
    this._pendingNatural = false;
    cancel?.();
  }

  /** Публикует unit: выпускает sync timer только вне host-транзакции и ровно один раз. */
  _commit(): void {
    if (this._blocked() || this._o!._record._owner !== this || !this._pendingNatural) return;
    this._transaction(() => {
      this._clearTimer();
      settleChannels(this._o!);
      // Успешный inline hold позволяет снять fill:both effect и освободить host.
      // При hostile style сам effect остаётся визуальным fallback, но логическая
      // ссылка отпускается и aggregate продолжает терминализацию.
      try {
        this._holdInline();
        this._cancelAnim();
      } catch {
        this._anim = undefined;
      }
      this._writeBack();
      this._finish(true);
    });
  }

  private _writeBack(): void {
    storeChannels(this._o!._record, this._o!);
  }

  private _finish(natural: boolean): void {
    const o = this._o;
    if (!o) return;
    if (o._record._owner === this) o._record._owner = undefined;
    // Завершённый слот может оставаться в ещё живом aggregate. Его trajectory
    // и handoff executor больше не нужны ни одному terminal control.
    this._samples = undefined;
    this._delegate = undefined;
    this._o = undefined;
    o._onDone(natural);
  }
}
