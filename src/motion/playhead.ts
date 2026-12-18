import { stoppedMotion } from './stopped.js';
import { failMotion, number } from './model.js';
import { Run, type ControlOperation } from './runtime.js';
import type { MotionPlayback, Playback } from './types.js';

let stoppedView: MotionPlayback | undefined;

/** Дополняет тот же Playback; новые часы, wrapper и registry не создаются. */
export function playhead(playback: Playback): MotionPlayback {
  if (playback === stoppedMotion) return stoppedView ??= {
    ...stoppedMotion, time: 0,
    get timeScale(): number | undefined { return undefined; }, set timeScale(_value: number) {},
    reverse() {},
  };
  if (stoppedView && playback === stoppedView) return stoppedView;
  if (!(playback instanceof Run)) failMotion('playhead: неподдерживаемый Playback');
  const run = playback;
  if (run._capture) return run as Run & MotionPlayback;
  if (!Object.isExtensible(run) || 'time' in run || 'timeScale' in run || 'reverse' in run)
    failMotion('playhead: свойства контролов недоступны');
  let lastTime: number | undefined = run.duration === 0 ? 0 : undefined;
  let lastRate: number | undefined = run._groups.size ? 1 : undefined;
  Object.defineProperties(run, {
    time: { get(): number | undefined {
      let now: number | undefined, position: number | undefined;
      for (const track of run._tracks()) {
        const group = track._group;
        now ??= number(group._engine._host.now(), 'clock');
        const current = group._busy ? track._elapsed
          : group._position(track, Math.max(0, now - group._stamp), group._native?.currentTime);
        if (position !== undefined && position !== current) return undefined;
        position = current;
      }
      return position ?? lastTime;
    } },
    timeScale: {
      get(): number | undefined {
        let rate: number | undefined;
        for (const track of run._tracks()) {
          if (rate !== undefined && rate !== track._rate) return undefined;
          rate = track._rate;
        }
        return rate ?? lastRate;
      },
      set(value: number) {
        if (!run._groups.size) return;
        const rate = number(value, 'timeScale');
        run._apply((group, tracks) => applyRate(group, tracks, rate));
      },
    },
    reverse: { value(): void { run._apply(applyRate); } },
  });
  run._capture = track => { lastTime = Math.min(run.duration, track._elapsed); lastRate = track._rate; };
  return run as Run & MotionPlayback;
}

/** Подключается только представлением playhead, не является отдельным исполнителем. */
function applyRate(group: Parameters<ControlOperation>[0], tracks: Parameters<ControlOperation>[1], rate?: number): void {
  const requested = rate ?? -tracks[0]!._rate, effect = group._native;
  if (requested >= 0 && effect && tracks.length === group._tracks.length &&
      typeof effect.updatePlaybackRate === 'function') {
    group._lock(true);
    try {
      // Отложенная смена скорости в WebKit сбрасывает позу при нуле.
      if (requested) effect.updatePlaybackRate(requested);
      else effect.playbackRate = 0;
      for (const track of tracks) {
        track._rate = rate ?? -track._rate;
        group._sample(track);
      }
    } finally { group._lock(false); }
    return;
  }
  group._detach();
  for (const track of tracks) {
    track._rate = rate ?? -track._rate;
    group._sample(track);
  }
  group._render();
  for (const track of tracks) if (!track._paused && group._ended(track)) group._end(track, true);
}
