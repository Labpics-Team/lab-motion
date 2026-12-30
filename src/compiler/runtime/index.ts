/** Native playback with a precomputed WAAPI frame and timing. */
import { nativeFinished } from '../../internal/native-finished.js';
import type { NativeControls, NativeTarget } from '../../native/index.js';

export type { NativeControls, NativeTarget } from '../../native/index.js';

export interface CompiledNativeCall {
  readonly o: number;
  readonly f?: never;
  readonly d: number;
  readonly e: string;
}

interface CompiledFrame {
  readonly o?: never;
  readonly f: Record<string, string | number>;
  readonly d: number;
  readonly e: string;
}

export function animateCompiled(target: NativeTarget, artifact: CompiledNativeCall | CompiledFrame): NativeControls {
  const source = typeof target === 'string'
    ? document.querySelectorAll(target)
    : 'animate' in target ? [target] : target;
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion)').matches;
  const animations = Array.from(source, element => element.animate(artifact.f ?? { opacity: artifact.o! }, {
    duration: reduced ? 0 : artifact.d,
    easing: reduced ? 'linear' : artifact.e,
    delay: 0,
    fill: 'both',
  })) as NativeControls;
  animations.finished = Promise.all(animations.map(nativeFinished));
  return animations;
}
