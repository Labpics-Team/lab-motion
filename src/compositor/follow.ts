import { MotionParamError } from '../errors.js';
import type { MotionValue } from '../motion-value.js';
import type { MotionResult } from '../internal/types.js';
import { createInputVelocityTracker, DEFAULT_VELOCITY_WINDOW_S, type InputVelocityTracker } from '../internal/velocity-tracker.js';
import { CompositorSpring, type CompositorSpringOptions } from './core.js';

/** Число — секунды, у PointerEvent и других событий timeStamp в миллисекундах. */
type InputTime = number | { readonly timeStamp: number };

/** Прямой ввод и автономное продолжение одной пружины. */
export interface CompositorFollow extends Pick<CompositorSpring,
  'tier' | 'mode' | 'value' | 'start' | 'retarget' | 'handoffToLive' | 'handoffToCompositor' |
  'finished' | 'cancel' | 'stop' | 'destroy'> {
  /** Захватить положение и скорость. Передайте событие или время в секундах. */
  beginFollow(time: InputTime): number;
  /** Передать абсолютное положение и событие или время в секундах. */
  follow(value: number, time: InputTime): void;
  /** Отпустить ввод в target. Время отпускания учитывает неподвижное удержание. */
  settle(target: number, time: InputTime): void;
}

/** Универсальный input-протокол; UI определяет координаты, ограничения и конечную цель. */
export function createCompositorFollow(options: CompositorSpringOptions): CompositorFollow {
  return new InputSpring(options);
}

class InputSpring extends CompositorSpring implements CompositorFollow {
  private _following: {
    tracker: InputVelocityTracker;
    t: number;
    at: number;
    origin: number;
    velocity: number;
    finished?: Promise<MotionResult>;
    release?: (result: MotionResult | PromiseLike<MotionResult>) => void;
  } | undefined;

  override get finished(): Promise<MotionResult> {
    const input = this._following;
    if (!input) return super.finished;
    // Подписка во время жеста продолжается через его отпускание до покоя.
    return input.finished ??= new Promise(resolve => { input.release = resolve; });
  }

  beginFollow(time: InputTime): number {
    if (!this._now || this._cleaning) return this._from;
    const t = this._seconds(time);
    if (!this._apply) throw new MotionParamError('LM182');
    const generation = ++this._epoch;
    const previous = this._from;
    const following = this._following;
    const mv = this._mv;
    let value = previous;
    let velocity = following ? this._inputVelocity() : mv?.velocity ?? 0;
    if (this._host && !mv && !following) {
      const read = this._snapshot(generation);
      if (!read) return this._from;
      value = read.value;
      velocity = read.velocity;
    }
    const tracker = createInputVelocityTracker();
    if (velocity !== 0) {
      const dt = DEFAULT_VELOCITY_WINDOW_S / 2;
      tracker.push(-velocity * dt, -dt);
    }
    tracker.push(0, 0);
    // Live callback теряет право записи до вызова пользовательского writer.
    // При ошибке writer сохранённый MotionValue остаётся остановленным и повторяемым.
    mv?.stop();
    this._following = { tracker, t, at: t, origin: value, velocity };
    this._mv = undefined;
    try {
      // Reentry видит новый ввод; native donor снимается после underlying-записи.
      this._writeInput(value);
    } catch (error) {
      if (this._epoch === generation) {
        this._from = previous;
        this._following.release?.({ status: 'stopped' });
        this._following = following;
        this._mv = mv;
      } else mv?.destroy();
      throw error;
    }
    following?.release?.({ status: 'stopped' });
    mv?.destroy();
    return this._from;
  }

  follow(value: number, time: InputTime): void {
    if (!this._now || this._cleaning) return;
    this._validateValue(value);
    this._trackInput(value, time);
    this._epoch++;
    this._writeInput(value);
  }

  settle(target: number, time: InputTime): void {
    if (!this._now || this._cleaning) return;
    this._validateValue(target);
    this._trackInput(this._from, time);
    // Legacy seconds may have an arbitrary origin. Event timestamps share the frame clock.
    this.retarget(target, typeof time === 'number' ? undefined : this._following!.t * 1000);
  }

  override start(): void {
    if (this._following) this.retarget(this._to);
    else super.start();
  }

  override retarget(target: number, time?: number): void {
    const input = this._following;
    if (!input) return super.retarget(target);
    if (!this._now || this._cleaning) return;
    this._validateValue(target);
    if (this._tier === 3) {
      this._following = undefined;
      super.retarget(target);
    } else {
      this._retargetFrom(this._from, this._inputVelocity(), target, ++this._epoch, undefined, time);
    }
    if (this._following !== input) input.release?.(super.finished);
  }

  override handoffToCompositor(target = this._to): void {
    if (this._following) this.retarget(target);
    else super.handoffToCompositor(target);
  }

  override handoffToLive(target?: number): MotionValue {
    const input = this._following;
    if (!input || !this._now || this._cleaning) return super.handoffToLive(target);
    if (target !== undefined) this._validateValue(target);
    const generation = ++this._epoch;
    const to = target ?? this._to;
    const mv = this._startLive(
      this._tier === 3 ? to : this._from,
      this._tier === 3 ? 0 : this._inputVelocity(),
      to,
      generation,
    );
    if (this._following !== input) input.release?.(mv.finished);
    return mv;
  }

  override stop(): void {
    if (!this._cleaning) this._endInput(true);
    super.stop();
  }

  protected override _commitOwner(): void {
    this._endInput(!this._now);
    super._commitOwner();
  }

  private _endInput(stopped: boolean): void {
    if (stopped) this._following?.release?.({ status: 'stopped' });
    this._following = undefined;
  }

  private _writeInput(value: number): void {
    const input = this._following;
    const written = this._onLiveFrame(value);
    // Reentrant follow сохраняет input-owner; settle/handoff заменяют его.
    // Подавленный до apply кадр не выдаёт право снять native donor.
    if (written && this._following === input) this._releaseHost();
  }

  private _validateValue(value: number): void {
    if (!Number.isFinite(value)) throw new MotionParamError('LM009');
  }

  private _seconds(time: InputTime): number {
    const t = typeof time === 'number' ? time : time?.timeStamp / 1000;
    if (!Number.isFinite(t) || (this._following && t < this._following.t)) {
      throw new MotionParamError('LM183');
    }
    return t;
  }

  private _trackInput(value: number, time: InputTime): void {
    const t = this._seconds(time);
    if (!this._following) throw new MotionParamError('LM184');
    const input = this._following;
    input.t = t;
    input.tracker.push(value - input.origin, t - input.at);
  }

  private _inputVelocity(): number {
    const input = this._following!;
    // При немедленном re-release prior не проходит через вычитание больших координат/часов.
    return input.t === input.at && this._from === input.origin
      ? input.velocity : input.tracker.velocity();
  }
}
