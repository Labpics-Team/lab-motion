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
  // An adopted group can include different clocks or rates. Expose only a shared value.
  const shared = (rate: boolean): number | undefined => {
    let now: number | undefined, value: number | undefined;
    for (const track of run._tracks()) {
      const group = track._group;
      const current = rate ? track._rate : group._busy ? track._elapsed :
        group._position(track, now ??= number(group._engine._host.now(), 'clock'), group._native?.currentTime);
      if (value !== undefined && value !== current) return;
      value = current;
    }
    return value ?? (rate ? lastRate : lastTime);
  };
  Object.defineProperties(run, {
    time: { get: () => shared(false) },
    timeScale: {
      get: () => shared(true),
      set(value: number) {
        if (!run._groups.size) return;
        const rate = number(value, 'timeScale');
        run._apply((track, effect) => applyRate(track, effect, rate));
      },
    },
    reverse: { value(): void { run._apply(applyRate); } },
  });
  run._capture = track => { lastTime = Math.min(run.duration, track._elapsed); lastRate = track._rate; };
  return run as Run & MotionPlayback;
}

/** Подключается только представлением playhead, не является отдельным исполнителем. */
function applyRate(track: Parameters<ControlOperation>[0], effect?: Animation, rate = -track._rate): boolean {
  track._rate = rate;
  if (!effect || rate < 0 || typeof effect.updatePlaybackRate !== 'function') return false;
  // Отложенная смена скорости в WebKit сбрасывает позу при нуле.
  if (rate) effect.updatePlaybackRate(rate);
  else effect.playbackRate = 0;
  return true;
}
