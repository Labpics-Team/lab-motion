import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  MotionParamError,
  MotionValue,
  type MotionParamErrorCode,
} from '../src/driver/index.js';
import { LAST_MOTION_PARAM_ERROR_CODE } from '../src/errors.js';

const code: MotionParamErrorCode = 'LM123';
// @ts-expect-error Код обязан содержать ровно три цифры.
const malformedCode: MotionParamErrorCode = 'LM12';
void malformedCode;

describe('MotionParamError code contract', () => {
  it('не отражает входные значения во внутреннее сообщение', () => {
    const error = new MotionParamError(code);
    expect(error.code).toBe('LM123');
    expect(error.message).toBe('LM123');
    expect(error).toBeInstanceOf(Error);
  });

  it.each([
    [{ response: 0 }, 'LM108'], [{ bounce: 1 }, 'LM109'], [{ duration: 0.3 }, 'LM088'],
    [{ response: '320' }, 'LM108'], [{ bounce: null }, 'LM109'], [{ bounce: true }, 'LM109'],
    [{ mass: '1', stiffness: 120, damping: 10 }, 'LM088'],
    [{ mass: 1, stiffness: '120', damping: 10 }, 'LM089'],
    [{ mass: 1, stiffness: 120, damping: '10' }, 'LM090'],
    [[], 'LM088'], [{ response: 360, bounc: .4 }, 'LM088'],
    [{ mass: 1, stiffness: 120, damping: 10, duration: 420 }, 'LM088'],
    [{ get unknown() { throw new Error('unknown getter'); } }, 'LM088'],
    [{ mass: 1, stiffness: 100, damping: 20, response: 300 }, 'LM088'],
    [{ mass: 0, stiffness: 100, damping: 20 }, 'LM088'],
    [{ mass: 1, stiffness: -1, damping: 20 }, 'LM089'],
    [{ mass: 1, stiffness: 100, damping: 0 }, 'LM091'],
  ] as const)('keeps the code separate from the reason (case %#)', (spring, code) => {
    expect.assertions(3);
    try {
      Reflect.construct(MotionValue, [{ initial: 0, spring }]);
    } catch (error) {
      expect(error).toBeInstanceOf(MotionParamError);
      expect(error).toMatchObject({ code });
      expect((error as Error).message).not.toBe(code);
    }
  });

  it('сохраняет старый публичный строковый конструктор', () => {
    const error = new MotionParamError('bad param');
    expect(error.message).toBe('bad param');
    expect(error.code).toBe('LM000');
  });

  it.each(['LM999', 'LM1234', 'LM045x'])('не выдаёт %s за код текущего каталога', message => {
    const error = new MotionParamError(message);
    expect(error.message).toBe(message);
    expect(error.code).toBe('LM000');
  });

  it('держит runtime-границу равной последней строке каталога', () => {
    const catalog = readFileSync(new URL('../docs/errors.md', import.meta.url), 'utf8');
    const codes = [...catalog.matchAll(/^\| `(LM\d{3})` \|/gm)].map((match) => match[1]);
    expect(codes).not.toHaveLength(0);
    expect(codes.at(-1)).toBe(LAST_MOTION_PARAM_ERROR_CODE);
    expect(codes.every((code, index) => code === `LM${String(index).padStart(3, '0')}`))
      .toBe(true);
  });
});
