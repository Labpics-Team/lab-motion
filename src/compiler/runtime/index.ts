/** Native playback with a precomputed WAAPI frame and timing. */
import { nativeFinished } from '../../internal/native-finished.js';
import type { NativeControls, NativeTarget } from '../../native/index.js';

export type { NativeControls, NativeTarget } from '../../native/index.js';

/** Both timing variants are prepared by the plugin; only the preference is live. */
export interface CompiledNativeCall {
  readonly f: Record<string, string | number>;
  readonly t: KeyframeAnimationOptions;
  readonly z: KeyframeAnimationOptions;
  readonly l: number;
  readonly s: number;
  readonly r?: boolean;
}

export function animateCompiled(target: NativeTarget, artifact: CompiledNativeCall): NativeControls {
  if (typeof target === 'string') target = document.querySelectorAll(target);
  const reduced = artifact.r ?? globalThis.matchMedia?.('(prefers-reduced-motion)').matches;
  const animations = Array.from('animate' in target ? [target] : target, (element, index) => element.animate(artifact.f, {
    ...reduced ? artifact.z : artifact.t,
    delay: reduced ? 0 : artifact.l + artifact.s * index,
  })) as NativeControls;
  animations.finished = Promise.all(animations.map(nativeFinished));
  return animations;
}
