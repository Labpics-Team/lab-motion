/** Минимальный платформенный контракт для headless reduced-motion API. */
export interface MediaQueryResult {
  readonly matches: boolean;
}

/** Совместим с window.matchMedia, но не требует lib.dom у потребителя. */
export type MatchMediaLike = (query: string) => MediaQueryResult;

/** Нет поддержки медиа-запросов — движение остаётся обычным. */
export function prefersReducedMotion(matchMedia: MatchMediaLike | undefined): boolean {
  try {
    return !!matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
