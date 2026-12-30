/** Reuse the native solver's cached curve instead of shipping a second copy of its samples. */
import { springLinear } from '../native/spring-linear.js';
import { frameLiteral } from './core.js';

export function nativeDefaultArtifactLiteral(opacity: number): string {
  const [duration, ease] = springLinear();
  return frameLiteral(`{opacity:${opacity}}`, duration, ease);
}
