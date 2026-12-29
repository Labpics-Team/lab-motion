/**
 * errors.ts — typed domain boundary for motion engine errors.
 *
 * L1 Domain / cross-cutting. No DOM, no window, no clock.
 * Only MotionParamError is public; it is the sole error type
 * callers should catch to distinguish invalid inputs from bugs.
 */

type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

/** Стабильный машинный код ошибки параметров. */
export type MotionParamErrorCode = `LM${Digit}${Digit}${Digit}`;

const MOTION_PARAM_ERROR_CODE = /^LM\d{3}$/;

/** Последний непрерывный код каталога; contract-тест сверяет его с docs/errors.md. */
export const LAST_MOTION_PARAM_ERROR_CODE: MotionParamErrorCode = 'LM184';

/** Thrown when caller-supplied physics parameters are invalid (invariant 2). */
export class MotionParamError extends Error {
  override readonly name = 'MotionParamError';
  declare readonly code: MotionParamErrorCode;

  /** The message may contain a short static hint. Catch by code, never by text. */
  constructor(message: string) {
    super(message);
    const code = message.split(': ', 1)[0]!;
    this.code = code <= LAST_MOTION_PARAM_ERROR_CODE && MOTION_PARAM_ERROR_CODE.test(code)
      ? code as MotionParamErrorCode
      : 'LM000';
  }
}
