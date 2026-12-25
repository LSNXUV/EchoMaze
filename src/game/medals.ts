import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from './config';
import { getActiveSettings } from './settings-contract';
import { createMedalArt } from '../ui/medal-art';
import { attachCardTilt } from '../ui/effects';

export interface MedalsState {
  best: Partial<Record<DifficultyId, number>>;
}

let activePlayerId: string | null = null;

function key(): string {
  const settings = getActiveSettings();
  return `echomaze.progress.current.${settings.revision}.${settings.scoreEpoch}.${encodeURIComponent(activePlayerId ?? 'guest')}`;
}

export function setMedalPlayer(playerId: string | null): void {
  activePlayerId = playerId || null;
}

export function loadMedals(): MedalsState {
  try {
    const raw = JSON.parse(localStorage.getItem(key()) ?? '{"best":{}}') as MedalsState;
    const best: MedalsState['best'] = {};
    for (const id of DIFFICULTY_ORDER) {
      if (Number.isFinite(raw.best?.[id]) && raw.best[id]! > 0) best[id] = raw.best[id];
    }
    return { best };
  } catch {
    return { best: {} };
  }
}

/** Authoritative replacement: a deleted score never survives in a local cache. */
export function replaceCloudMedals(bests: MedalsState['best']): MedalsState {
  const best: MedalsState['best'] = {};
  for (const id of DIFFICULTY_ORDER) {
    if (Number.isFinite(bests[id]) && bests[id]! > 0) best[id] = bests[id];
  }
  const state = { best };
  try {
    localStorage.setItem(key(), JSON.stringify(state));
  } catch {
    /* storage unavailable */
  }
  return state;
}

export function saveMedal(difficulty: DifficultyId, time: number): MedalsState {
  const state = loadMedals();
  if (!DIFFICULTY_ORDER.includes(difficulty) || !Number.isFinite(time) || time <= 0) return state;
  const old = state.best[difficulty];
  if (old === undefined || time < old) state.best[difficulty] = time;
  return replaceCloudMedals(state.best);
}

export function medalCount(state: MedalsState): number {
  return DIFFICULTY_ORDER.filter((id) => state.best[id] !== undefined).length;
}

/** Delete old progress storage keys; they are never read or migrated. */
export function clearOldMedalCaches(): void {
  try {
    for (const oldKey of Object.keys(localStorage)) {
      if (oldKey.startsWith('echomaze.medals.')) localStorage.removeItem(oldKey);
    }
  } catch {
    /* storage unavailable */
  }
}

export function renderMedalRack(
  container: HTMLElement | null,
  state = loadMedals(),
  selectedDifficulty?: DifficultyId,
): void {
  if (!container) return;
  container.replaceChildren();
  for (const id of DIFFICULTY_ORDER) {
    const config = DIFFICULTIES[id];
    const earned = state.best[id] !== undefined;
    const badge = document.createElement('div');
    badge.className = `medal-badge tier-${id}${earned ? ' is-earned' : ''}${selectedDifficulty === id ? ' is-selected' : ''}`;
    badge.dataset.medalTier = id;
    badge.title = earned
      ? `${config.medal} · 最快 ${state.best[id]!.toFixed(2)}s`
      : `${config.medal} · 通关「${config.label}」解锁`;

    const artWrap = document.createElement('div');
    artWrap.className = 'medal-art-wrap';
    artWrap.append(createMedalArt(id, earned));

    const meta = document.createElement('div');
    meta.className = 'medal-meta';
    const label = document.createElement('span');
    label.className = 'medal-label';
    label.textContent = config.medal;
    const progress = document.createElement('span');
    progress.className = 'medal-progress mono';
    progress.textContent = earned ? `${state.best[id]!.toFixed(1)}s` : config.label;
    meta.append(label, progress);

    badge.append(artWrap, meta);
    attachCardTilt(badge);
    container.append(badge);
  }
}
