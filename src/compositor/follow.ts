import { MotionParamError } from '../errors.js';
import type { MotionValue } from '../motion-value.js';
import type { MotionResult } from '../internal/types.js';
import { createInputVelocityTracker, DEFAULT_VELOCITY_WINDOW_S, type InputVelocityTracker } from '../internal/velocity-tracker.js';
import { CompositorSpring, validateFinite, type CompositorSpringOptions } from './core.js';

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
  declare private _following: {
    tracker: InputVelocityTracker;
    t: number;
    at: number;
    origin: number;
    velocity: number;
    finished?: Promise<MotionResult>;
    _release?: (result: MotionResult | PromiseLike<MotionResult>) => void;
  } | undefined;

  override get finished(): Promise<MotionResult> {
    const input = this._following;
    if (!input) return super.finished;
    // Подписка во время жеста продолжается через его отпускание до покоя.
    return input.finished ??= new Promise(resolve => { input._release = resolve; });
  }

  beginFollow(time: InputTime): number {
    if (this._blocked()) return this._from;
    const t = this._seconds(time);
    if (!this._apply) throw new MotionParamError('LM182: beginFollow needs apply');
    const generation = ++this._epoch;
    const { _from: previous, _following: following, _mv: mv } = this;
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
        this._following._release?.({ status: 'stopped' });
        this._following = following;
        this._mv = mv;
      } else mv?.destroy();
      throw error;
    }
    following?._release?.({ status: 'stopped' });
    mv?.destroy();
    return this._from;
  }

  follow(value: number, time: InputTime): void {
    if (this._blocked()) return;
    validateFinite(value);
    this._trackInput(value, time);
    this._epoch++;
    this._writeInput(value);
  }

  settle(target: number, time: InputTime): void {
    if (this._blocked()) return;
    validateFinite(target);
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
    if (this._blocked()) return;
    validateFinite(target);
    this._releaseInput(input, () => {
      if (this._tier === 3) {
        this._following = undefined;
        super.retarget(target);
      } else {
        this._retargetFrom(this._from, this._inputVelocity(), target, ++this._epoch, undefined, time);
      }
    });
  }

  override handoffToCompositor(target = this._to): void {
    if (this._following) this.retarget(target);
    else super.handoffToCompositor(target);
  }

  override handoffToLive(target?: number): MotionValue {
    const input = this._following;
    if (!input || this._blocked()) return super.handoffToLive(target);
    if (target !== undefined) validateFinite(target);
    const to = target ?? this._to;
    return this._releaseInput(input, () => this._startLive(
      this._tier === 3 ? to : this._from,
      this._tier === 3 ? 0 : this._inputVelocity(),
      to,
      ++this._epoch,
    ));
  }

  private _releaseInput<T>(input: NonNullable<InputSpring['_following']>, run: () => T): T {
    const generation = this._epoch + 1;
    try {
      const result = run();
      if (input._release && this._following !== input) {
        if (generation !== this._epoch) input._release({ status: 'stopped' });
        else {
          // Чтение finished у host тоже может передать управление новому движению.
          const current = super.finished;
          if (generation === this._epoch) {
            this._completion = input.finished;
            if (this._mv) this._linked = current;
          }
          input._release(current);
        }
      }
      return result;
    } catch (error) {
      // До передачи жест можно повторить. После неё наблюдателю уже нечего ждать.
      if (this._following !== input) input._release?.({ status: 'stopped' });
      throw error;
    }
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
    if (stopped) this._following?._release?.({ status: 'stopped' });
    this._following = undefined;
  }

  private _writeInput(value: number): void {
    const input = this._following;
    const written = this._onLiveFrame(value);
    // Reentrant follow сохраняет input-owner; settle/handoff заменяют его.
    // Подавленный до apply кадр не выдаёт право снять native donor.
    if (written && this._host !== undefined && this._following === input) this._releaseHost();
  }

  private _seconds(time: InputTime): number {
    const stamp = typeof time === 'number' ? time : time?.timeStamp;
    const t = typeof time === 'number' ? stamp : stamp / 1000;
    if (!Number.isFinite(stamp) || (this._following && t < this._following.t)) {
      throw new MotionParamError('LM183: expected increasing seconds or event.timeStamp in ms');
    }
    return t;
  }

  private _trackInput(value: number, time: InputTime): void {
    const t = this._seconds(time);
    const input = this._following;
    if (!input) throw new MotionParamError('LM184: call beginFollow first');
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
