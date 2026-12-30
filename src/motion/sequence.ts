import { MAX_CHANNELS, failMotion, number, properties, snapshot, timing } from './model.js';
import { resolvePosition } from '../internal/position.js';
import { stoppedMotion } from './stopped.js';
import { runtime, type Runtime, type Draft } from './runtime.js';
import type { MotionOptions, Playback, SequenceOptions, SequenceStep } from './types.js';
import type { Segment } from './program.js';

// До _execute сборщик владеет отдельным массивом сегментов каждого канала.
// Входные программы остаются неизменными; готовый план читает только runtime.
type SequenceDraft = Pick<Draft, '_group'> & {
  _program: { _key: string; _segments: Segment[]; _duration: number; _identity: undefined };
  _reduced: boolean;
};

/** Планирование шкалы отделено от исполнения: одиночный animate не удерживает его код. */
export function runSequence(engine: Runtime, steps: readonly SequenceStep[], options?: SequenceOptions,
  scope?: { _root(): ParentNode | undefined; _options(local: MotionOptions): MotionOptions }): Playback {
  const list = snapshot(steps, 'sequence');
  const labels = new Map<string, number>();
  const sequenceClock = timing(options as MotionOptions | undefined);
  const terminal = sequenceClock._reduced || engine._host.reduced();
  const merged = new Map<Element, Record<string, SequenceDraft>>();
  const drafts: SequenceDraft[] = [];
  let cursor = 0, previousStart = 0, end = 0, count = 0;
  for (const tuple of list) {
    if (typeof tuple === 'string') {
      if (!/^[\w-]+$/.test(tuple) || labels.has(tuple)) failMotion('Метка: ' + tuple);
      labels.set(tuple, cursor);
      continue;
    }
    const stepInput = snapshot(tuple, 'sequence step', 2);
    if (stepInput.length > 3) failMotion('sequence step');
    const [target, props, option] = stepInput as unknown as typeof tuple;
    const { at, ...rest } = option ?? {};
    const offset = number(resolvePosition(at, labels, cursor, previousStart), 'at', 0);
    const input = properties(props), clock = timing(scope ? scope._options(rest) : rest);
    const root = scope?._root();
    if (scope && !root) return stoppedMotion;
    const selected = root && typeof target === 'string' ? root.querySelectorAll(target) : target;
    const step = engine._draft(selected, input, clock, offset + sequenceClock._delay, (element, key) => {
      const prior = merged.get(element)?.[key]?._program._segments.at(-1);
      return prior && { _coordinates: prior._to, _unit: prior._unit };
    }, terminal);
    for (const { _group, _program: path, _reduced } of step) {
      count += path._segments.length;
      if (count > MAX_CHANNELS) failMotion('Слишком много сегментов');
      let channels = merged.get(_group._element);
      if (!channels) merged.set(_group._element, channels = Object.create(null) as Record<string, SequenceDraft>);
      let channel = channels[path._key];
      if (!channel) {
        channel = channels[path._key] = { _group, _reduced, _program: { ...path, _identity: undefined, _segments: [] } };
        drafts.push(channel);
      } else {
        channel._reduced = _reduced;
        const first = path._segments[0]!, last = channel._program._segments.at(-1)!;
        if (first._at < last._end) failMotion('Пересечение шагов');
        if (first._from.length !== last._to.length) failMotion('Разные единицы from/to');
      }
      for (const segment of path._segments) channel._program._segments.push(segment);
      end = Math.max(end, path._duration);
    }
    previousStart = offset; cursor = Math.max(0, end - sequenceClock._delay);
  }
  if (scope && !scope._root()) return stoppedMotion;
  for (const draft of drafts) draft._program._duration = end;
  return engine._execute(drafts);
}

export function sequence(steps: readonly SequenceStep[], options?: SequenceOptions): Playback {
  return runSequence(runtime, steps, options);
}
