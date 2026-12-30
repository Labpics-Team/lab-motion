import { MAX_CHANNELS, failMotion, number, properties, snapshot, timing } from './model.js';
import { runtime, type Runtime, type Draft } from './runtime.js';
import type { MotionOptions, Playback, SequenceOptions, SequenceStep } from './types.js';
import type { Segment } from './program.js';

// До _execute сборщик владеет отдельным массивом сегментов каждого канала.
// Входные программы остаются неизменными; готовый план читает только runtime.
type SequenceDraft = Pick<Draft, '_group'> & {
  _program: Omit<Draft['_program'], '_segments' | '_duration'> & { _segments: Segment[]; _duration: number };
  _reduced: boolean;
};

/** Планирование шкалы отделено от исполнения: одиночный animate не удерживает его код. */
export function runSequence(engine: Runtime, steps: readonly SequenceStep[], options?: SequenceOptions): Playback {
  const list = snapshot(steps, 'sequence');
  const sequenceClock = timing(options as MotionOptions | undefined);
  const terminal = sequenceClock._reduced || engine._host.reduced();
  const merged = new Map<Element, Map<string, SequenceDraft>>();
  const drafts: SequenceDraft[] = [];
  let cursor = 0, previousStart = 0, end = 0, count = 0;
  for (const tuple of list) {
    const [target, props, option] = snapshot(tuple, 'sequence step', 2) as unknown as SequenceStep;
    if (tuple.length > 3) failMotion('Шаг: [target, properties, options]');
    const { at, ...rest } = option ?? {};
    const offset = at === '<' ? previousStart : at === undefined || at === '>' ? cursor : number(at, 'at', 0);
    const input = properties(props), clock = timing(rest);
    const step = engine._draft(target, input, clock, offset + sequenceClock._delay, (element, key) => {
      const prior = merged.get(element)?.get(key)?._program._segments.at(-1);
      return prior && { _coordinates: prior._to, _unit: prior._unit };
    }, terminal);
    for (const { _group, _program: path, _reduced } of step) {
      count += path._segments.length;
      if (count > MAX_CHANNELS) failMotion('Слишком много сегментов');
      let channels = merged.get(_group._element);
      if (!channels) merged.set(_group._element, channels = new Map());
      let channel = channels.get(path._key);
      if (!channel) {
        channel = { _group, _reduced, _program: { ...path, _identity: null, _segments: [] } };
        channels.set(path._key, channel);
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
  for (const draft of drafts) draft._program._duration = end;
  return engine._execute(drafts, drafts.every(draft => draft._reduced) ? 0 : end);
}

export function sequence(steps: readonly SequenceStep[], options?: SequenceOptions): Playback {
  return runSequence(runtime, steps, options);
}
