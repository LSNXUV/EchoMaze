import { DIFFICULTIES, type DifficultyId } from '../game/config';
import { DEFAULT_MEDIA } from '../game/media-contract';
import { getActiveSettings } from '../game/settings-contract';

/** One art mapping for progress, settlement and rankings. */
export const MEDAL_ART: Readonly<Record<DifficultyId, string>> = Object.freeze({ ...DEFAULT_MEDIA.medals });
export function createMedalArt(id: DifficultyId, earned = true): HTMLImageElement {
  const image = document.createElement('img');
  const configured = getActiveSettings().media.medals[id];
  image.src = configured; image.width = 64; image.height = 64;
  image.referrerPolicy = 'no-referrer';
  image.onerror = () => { image.onerror = null; if (configured !== MEDAL_ART[id]) image.src = MEDAL_ART[id]; };
  image.className = `medal-art${earned ? '' : ' is-locked'}`;
  image.alt = `${DIFFICULTIES[id].medal} · ${earned ? '已获得' : '未获得'}`;
  image.decoding = 'async';
  return image;
}
export function renderVictoryMedal(container: HTMLElement | null, id: DifficultyId): void {
  container?.replaceChildren(createMedalArt(id));
}
